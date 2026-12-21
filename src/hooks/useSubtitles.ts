import { useEffect, useRef, useState } from 'react'

import {
  baseLang,
  onModelProgress,
  prepare,
  translateLine,
  translationSupported,
} from '../lib/translate'
import type { CaptionLine } from '../types'
import { maskProfanity } from '../lib/profanity'

export type SubtitleState = {
  /** The line to show, already in the reader's language where possible. */
  line: CaptionLine | null
  status: 'off' | 'preparing' | 'on' | 'unavailable'
  notice: string | null
}

/**
 * Turn the class's captions into subtitles in one person's language.
 *
 * ## Only finals are translated
 *
 * Speech recognition revises an interim line several times a second. Handing
 * every revision to a translator would queue work faster than it completes and
 * show a sentence flickering between two languages as it is being spoken. So a
 * sentence is translated once it has settled, and while someone is still
 * talking the band keeps the previous finished line rather than showing a
 * half-formed one in the wrong language.
 *
 * That is also the honest thing to show: a translation of half a sentence is
 * frequently not a half-translation, it is a different sentence.
 *
 * ## Nothing leaves this machine
 *
 * See `translate.ts` — the model is on the device. A participant reading in
 * Tamil is not visible to the host, to the room, or to anyone else.
 */
/** A line with any bad word starred, including one a translator produced. */
const clean = (l: CaptionLine | null): CaptionLine | null => (l ? { ...l, text: maskProfanity(l.text) } : l)

export function useSubtitles(lines: CaptionLine[], target: string): SubtitleState {
  const state = useSubtitlesRaw(lines, target)
  return { ...state, line: clean(state.line) }
}

function useSubtitlesRaw(lines: CaptionLine[], target: string): SubtitleState {
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  /** 0..1 while the desktop build fetches its model the first time; else null. */
  const [progress, setProgress] = useState<number | null>(null)
  const [, bump] = useState(0)
  /** line id -> translated text. */
  const cache = useRef(new Map<string, string>())
  /** The last line we have a translation for, kept while someone is mid-sentence. */
  const settled = useRef<CaptionLine | null>(null)
  /** False once this screen is gone, so a late translation is not applied. */
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const wanted = baseLang(target)

  // Warm the model up as soon as a language is chosen, not on the first
  // sentence — otherwise the first thing the host says is the thing that gets
  // missed while a model downloads.
  useEffect(() => {
    if (!wanted) return
    let gone = false
    setReady(false)
    setFailed(false)
    if (!translationSupported()) {
      setFailed(true)
      return
    }
    // Warm the model with a real pair. Nothing has been said yet when a reader
    // picks English, and "English to English" used to count as a failure, so
    // choosing English switched translation off before the first line arrived.
    const source =
      lines.find((l) => l.lang && baseLang(l.lang) !== wanted)?.lang ?? (wanted === 'en' ? 'ta' : 'en')
    const stopWatching = onModelProgress((fraction) => {
      if (!gone) setProgress(fraction >= 1 ? null : fraction)
    })
    void prepare(source, wanted).then((ok) => {
      if (gone) return
      setProgress(null)
      if (ok) setReady(true)
      else setFailed(true)
    })
    return () => {
      gone = true
      stopWatching()
    }
    // Deliberately not keyed on `lines`: this is about the language pair, and
    // re-preparing on every caption would be a request per word.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted])

  const newest = lines.length > 0 ? lines[lines.length - 1] : null

  /**
   * A translation in flight is never abandoned because a newer line arrived.
   *
   * This used to cancel itself the way an effect normally should: the cleanup
   * set a `gone` flag and the result was dropped. That is right for fetching
   * something the screen is about to replace, and wrong here — and it is why
   * only the first sentence of a class was ever translated.
   *
   * The effect keys on the newest line, so it re-runs on *every* caption,
   * including the interim guesses that arrive several times a second while
   * somebody is still talking. Each re-run tore down the previous one. A
   * sentence took a few hundred milliseconds to translate and the next interim
   * landed well inside that window, so the finished translation was thrown away
   * unread, over and over. Only a sentence followed by real silence — the very
   * first "hello" of a class — survived long enough to be shown. Everything
   * after it stayed in the original language, which read as translation simply
   * stopping after one line.
   *
   * Each sentence is now translated exactly once and kept, whatever arrives
   * behind it. The only thing that stops a result being used is the component
   * going away, which `alive` tracks.
   */
  useEffect(() => {
    if (!wanted || !newest || !newest.final) return
    // Captured, because `newest` will have moved on by the time this resolves.
    const line = newest
    const from = baseLang(line.lang ?? 'en')
    if (!from || from === wanted) {
      settled.current = line
      bump((n) => n + 1)
      return
    }
    // Claimed before the await so a re-render cannot start the same sentence
    // twice; the empty string reads as "not ready yet" below.
    if (cache.current.has(line.id)) return
    cache.current.set(line.id, '')

    void translateLine(line.text, from, wanted).then((text) => {
      if (!alive.current) return
      cache.current.set(line.id, text)
      // A class runs for hours; the cache is only here to stop a re-render
      // re-translating the same sentence.
      if (cache.current.size > 300) {
        const oldest = cache.current.keys().next().value
        if (oldest !== undefined) cache.current.delete(oldest)
      }
      // Out-of-order arrivals are possible — a short sentence behind a long one
      // can finish first — and the band should never jump backwards.
      if (!settled.current || settled.current.at <= line.at) {
        settled.current = { ...line, text }
      }
      bump((n) => n + 1)
    })
  }, [newest, wanted])

  if (!wanted) {
    return { line: newest, status: 'off', notice: null }
  }
  if (failed) {
    // Still show the class what was said, in whatever language it was said in.
    return {
      line: newest,
      status: 'unavailable',
      notice: translationSupported()
        ? 'That language could not be loaded — showing the original.'
        : 'Subtitles could not be translated in this browser — showing the original. ' +
          'Chrome or Edge 138 and later can translate, and so can the Zpot desktop app.',
    }
  }

  const cached = newest && cache.current.get(newest.id)
  const line = cached ? { ...newest, text: cached } : settled.current

  return {
    line,
    status: ready ? 'on' : 'preparing',
    notice: ready
      ? null
      : progress !== null
        ? `Getting subtitles ready — ${Math.round(progress * 100)}% of a one-time download.`
        : 'Getting the language ready…',
  }
}
