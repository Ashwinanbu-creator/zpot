import { useEffect, useRef, useState } from 'react'

import { CaptionEngine, captionsSupported, type CaptionTrouble } from '../lib/captions'
import { LocalCaptionEngine, localCaptionsSupported } from '../lib/localCaptions'
import { isBrowser } from '../lib/platform'
import { scriptLanguage } from '../lib/translate'

export type UseCaptionsOptions = {
  /** Whether the viewer wants captions at all. */
  enabled: boolean
  /** From the config; the starting language before anybody picks one. */
  defaultLang: string
  /** Called for every interim guess and every settled sentence of our speech. */
  /**
   * A line, and the language it was recognised in.
   *
   * The language travels with the text because the *listener* is the one who
   * translates it — see translate.ts — and they cannot do that without knowing
   * what they are translating from.
   */
  onLine: (text: string, final: boolean, lang: string) => void
}

/**
 * Owns one caption engine, its language, and whatever it has to say for itself.
 *
 * This exists because all three class screens — host, participant and browser
 * host — need exactly the same thing, and previously each carried its own copy
 * of the engine lifecycle, its own `captionNotice` state and its own slightly
 * different wording for the same failure. Three copies of a state machine is
 * three places for it to drift.
 *
 * The engine is rebuilt when the language changes rather than mutated. A
 * recognition session's language is fixed once it starts, so switching means
 * cycling it regardless; keying the effect on `lang` gets that for free and
 * leaves one way to do it instead of two.
 */
/**
 * What to say when the recogniser cannot reach a service.
 *
 * The desktop build gets the specific truth. Chromium's Web Speech API posts
 * audio to Google's speech service with an API key compiled into the browser;
 * Chrome and Edge carry one, Electron does not, so in the packaged app every
 * request is refused and arrives here as a `network` error. Telling a teacher
 * on perfectly good Wi-Fi to check their network — which is what this used to
 * do — sends them to fix something that was never broken.
 *
 * In a browser the same code really does mean the network, so it says so.
 */
function unreachableText(): string {
  return isBrowser
    ? 'Captions have stopped responding — check the network. Still trying.'
    : 'Your own speech is not captioned here: the desktop app has no speech ' +
        'recognition service. Anyone who joins from Chrome or Edge is captioned for ' +
        'the whole class, including on this screen.'
}

export function useCaptions({ enabled, defaultLang, onLine }: UseCaptionsOptions) {
  /**
   * The language the recogniser is told to expect — not a setting.
   *
   * Where the recogniser can work it out per sentence, it does, and nobody is
   * asked. That is the honest arrangement for these classes: they move between
   * Tamil and English inside a minute, and a menu that has to be changed to
   * match cannot keep up with a conversation. Forcing the wrong one is also
   * actively worse than not knowing — told to expect English, Whisper renders a
   * Tamil sentence as English-ish syllables, and the reverse.
   *
   * A browser cannot do this. Chromium's recogniser fixes the language when a
   * session starts and has no notion of working it out, so the web build uses
   * the configured tag and the desktop build detects.
   */
  const [spoken, setSpoken] = useState(() => {
    const initial = defaultLang && defaultLang !== 'auto' ? defaultLang : 'en-IN'
    if (!isBrowser) return initial
    try { return localStorage.getItem('bell.captionsLang') || initial } catch { return initial }
  })
  const lang = isBrowser ? spoken : 'auto'
  const spokenLanguage = isBrowser ? {
    value: spoken,
    change: (tag: string) => {
      setSpoken(tag)
      try { localStorage.setItem('bell.captionsLang', tag) } catch { /* session only */ }
    },
  } : undefined
  const [notice, setNotice] = useState<string | null>(null)
  /** Terminal: no recogniser here, or the microphone was refused. */
  const [unavailable, setUnavailable] = useState(false)

  // The engine is rebuilt whenever the language changes, and `onLine` is a new
  // function on most renders. Going through a ref keeps the callback current
  // without making it a reason to tear the recogniser down mid-sentence.
  const onLineRef = useRef(onLine)
  useEffect(() => {
    onLineRef.current = onLine
  }, [onLine])

  useEffect(() => {
    if (!enabled) return

    // Either engine will do. The desktop app's own recogniser is checked first
    // because in that build the browser one exists and does not work.
    if (isBrowser ? !captionsSupported() : !localCaptionsSupported()) {
      setUnavailable(true)
      setNotice(
        'This browser has no speech recognition, so your own words will not be captioned. ' +
          'Captions from everyone else still appear here.',
      )
      return
    }

    setUnavailable(false)
    setNotice(null)

    /**
     * Whichever recogniser this build actually has.
     *
     * The desktop app has Whisper on the machine, because Chromium's Web
     * Speech API needs a Google API key that Electron does not carry — it is
     * present, it starts, and it fails with `network` every time. A browser
     * has the real thing and needs no model. Both present the same interface,
     * so nothing below this line knows the difference.
     */
    const options = {
      lang,
      /**
       * The line is tagged with the language it is actually in, not with the
       * setting. When the recogniser is detecting ("auto") the setting names no
       * language at all, and a reader asking for Hindi would get the original
       * because `auto` has no translation pair — so the script decides. See
       * scriptLanguage.
       */
      onResult: (text: string, final: boolean) =>
        onLineRef.current(text, final, lang === 'auto' ? scriptLanguage(text) : lang),
      // Recoverable: shown while the engine retries, withdrawn when it recovers.
      onTrouble: (reason: CaptionTrouble) =>
        setNotice(reason === 'unreachable' ? unreachableText() : null),
      onUnavailable: (reason: string) => {
        setUnavailable(true)
        setNotice(reason)
      },
    }

    const engine = localCaptionsSupported()
      ? new LocalCaptionEngine({
          ...options,
          /**
           * The model is fetched once, on the first class that needs it, and
           * it is a few hundred megabytes. Saying so beats a silent minute in
           * which subtitles appear broken.
           */
          onProgress: (fraction) =>
            setNotice(
              fraction >= 1
                ? null
                : `Getting subtitles ready — ${Math.round(fraction * 100)}% of a one-time download.`,
            ),
        })
      : new CaptionEngine(options)

    engine.start()
    return () => engine.stop()
  }, [enabled, lang])

  // Turning captions off should not leave a stale complaint behind for the next
  // time they are turned on.
  useEffect(() => {
    if (!enabled) { setNotice(null); setUnavailable(false) }
  }, [enabled])

  return { lang, notice, unavailable, spokenLanguage }
}
