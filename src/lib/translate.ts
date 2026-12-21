import { isBrowser } from './platform'

/**
 * Live subtitles: the class in the language each person reads.
 *
 * ## Where the translating happens, and why there
 *
 * On the listener's own machine, not the speaker's and not a server. That is
 * what makes "only that participant" true by construction rather than by a
 * rule somebody has to enforce: the host says a sentence once, it crosses the
 * room once, and forty people can each be reading it in a different language
 * without the host knowing or the sentence leaving anybody's computer.
 *
 * It also means no translation service, no key, no per-word bill, and nothing
 * for a class in Tenkasi to wait on beyond their own laptop.
 *
 * ## Two engines, because the two builds have different ones
 *
 * A browser has Chrome's built-in Translator API, which keeps small language
 * models on the device and costs nothing to ship.
 *
 * The desktop app cannot use it. The Translator API is one of the components
 * Chromium fetches with a Google API key that only Chrome and Edge carry — the
 * same wall the Web Speech API runs into, and the reason Zpot carries its own
 * Whisper. Upgrading Electron does not help: on Chromium 152 `availability()`
 * simply never resolves, for any pair. So the desktop build carries its own
 * translation model and reaches it through `window.bell.translate`.
 *
 * Callers below this line do not know which of the two they are talking to.
 */

/** A language tag reduced to its base: "en-IN" and "en-GB" share one model. */
export function baseLang(tag: string | undefined): string {
  return (tag ?? '').split('-')[0].toLowerCase()
}

/**
 * Which language a recognised sentence is in, from the script it is written in.
 *
 * This exists because the desktop recogniser detects the language but never
 * says so. Whisper is told nothing and works it out per utterance — which is
 * the right behaviour, and what makes a class that moves between Tamil and
 * English legible — but the transcript comes back as text alone. transformers.js
 * can in principle return the language, except only alongside timestamps, and
 * its own decoder still carries "TODO add support for return_language", so it
 * is not something to build a feature on.
 *
 * Without this the line was tagged `auto`, and a reader who had asked for Hindi
 * got the original: `auto` is not a language, so there was no pair to translate
 * and nothing on screen to say why.
 *
 * Script is a complete answer for nine of the twelve languages Zpot offers, and
 * it costs one pass over the string. The two places it cannot help are honest
 * defaults: Devanagari is read as Hindi, which Marathi shares, and anything in
 * the Latin alphabet is read as English rather than French or Spanish. Both are
 * what these classrooms actually speak, and a wrong guess only means the
 * sentence is shown as it was said.
 */
export function scriptLanguage(text: string): string {
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    if (c >= 0x0b80 && c <= 0x0bff) return 'ta'
    if (c >= 0x0c00 && c <= 0x0c7f) return 'te'
    if (c >= 0x0c80 && c <= 0x0cff) return 'kn'
    if (c >= 0x0d00 && c <= 0x0d7f) return 'ml'
    if (c >= 0x0980 && c <= 0x09ff) return 'bn'
    if (c >= 0x0a80 && c <= 0x0aff) return 'gu'
    if (c >= 0x0a00 && c <= 0x0a7f) return 'pa'
    if (c >= 0x0b00 && c <= 0x0b7f) return 'or'
    if (c >= 0x0d80 && c <= 0x0dff) return 'si'
    if (c >= 0x0900 && c <= 0x097f) return 'hi'
    if (c >= 0x0600 && c <= 0x06ff) return 'ur'
  }
  return 'en'
}

/* ------------------------------------------------------------------ *
 * The browser engine: Chrome's built-in Translator
 * ------------------------------------------------------------------ */

type TranslatorInstance = {
  translate: (text: string) => Promise<string>
  destroy?: () => void
}

type TranslatorCtor = {
  availability: (opts: {
    sourceLanguage: string
    targetLanguage: string
  }) => Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>
  create: (opts: {
    sourceLanguage: string
    targetLanguage: string
    monitor?: (m: EventTarget) => void
  }) => Promise<TranslatorInstance>
}

function ctor(): TranslatorCtor | null {
  const w = globalThis as unknown as { Translator?: TranslatorCtor }
  return typeof w.Translator !== 'undefined' ? w.Translator : null
}

type Entry = { instance?: TranslatorInstance; pending?: Promise<TranslatorInstance | null>; failed?: boolean }
const pairs = new Map<string, Entry>()
const keyOf = (from: string, to: string) => `${from}>${to}`

/**
 * Both calls are bounded.
 *
 * `availability` is a local question and should answer at once, but it does
 * not always: in a window the operating system considers hidden it can hang
 * indefinitely, and an unbounded await there leaves the band saying "getting
 * the language ready" for the rest of the lesson. Giving up and showing the
 * original is a worse subtitle and a much better failure.
 *
 * `create` gets far longer because the first use of a pair downloads a model,
 * and on a slow line that is genuinely a minute's work.
 */
const limit = <T,>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))])

async function chromeReady(f: string, t: string): Promise<TranslatorInstance | null> {
  const Translator = ctor()
  if (!Translator) return null

  const key = keyOf(f, t)
  const found = pairs.get(key)
  if (found?.instance) return found.instance
  if (found?.failed) return null
  if (found?.pending) return found.pending

  const pending = (async () => {
    try {
      const state = await limit(Translator.availability({ sourceLanguage: f, targetLanguage: t }), 10_000)
      if (state === null || state === 'unavailable') {
        pairs.set(key, { failed: true })
        return null
      }
      const instance = await limit(Translator.create({ sourceLanguage: f, targetLanguage: t }), 90_000)
      if (!instance) {
        pairs.set(key, { failed: true })
        return null
      }
      pairs.set(key, { instance })
      return instance
    } catch {
      pairs.set(key, { failed: true })
      return null
    }
  })()

  pairs.set(key, { pending })
  return pending
}

/* ------------------------------------------------------------------ *
 * The desktop engine: Zpot's own model, in a child process
 * ------------------------------------------------------------------ */

/** Pairs already prepared, so choosing a language twice does not re-ask. */
const desktopReady = new Map<string, Promise<boolean>>()

function desktopPrepare(f: string, t: string): Promise<boolean> {
  const key = keyOf(f, t)
  const found = desktopReady.get(key)
  if (found) return found
  const pending = window.bell.translate.prepare(f, t).catch(() => false)
  desktopReady.set(key, pending)
  return pending
}

/**
 * How far along the one-time model download is, 0..1.
 *
 * Worth showing: the first class that switches subtitles on waits for a few
 * hundred megabytes, and a band that says nothing for two minutes looks like a
 * feature that does not work.
 */
export function onModelProgress(fn: (fraction: number) => void): () => void {
  if (isBrowser) return () => undefined
  return window.bell.translate.on((event) => {
    const e = event as { type?: string; fraction?: number }
    if (e?.type === 'progress' && typeof e.fraction === 'number') fn(e.fraction)
  })
}

/* ------------------------------------------------------------------ *
 * What the rest of the app uses
 * ------------------------------------------------------------------ */

export function translationSupported(): boolean {
  return isBrowser ? ctor() !== null : true
}

export function unavailableReason(): string {
  if (translationSupported()) return ''
  return (
    'Live subtitles need on-device translation, which this browser does not have. ' +
    'Chrome or Edge 138 and later can do it, and so can the Zpot desktop app.'
  )
}

/**
 * Make sure the pair is ready, downloading the model if this is its first use.
 *
 * Returns false when the pair cannot be served at all — an unsupported
 * browser, or a language with no model. Callers fall back to the original
 * text, which is always better than an empty band.
 */
export async function prepare(from: string, to: string): Promise<boolean> {
  const f = baseLang(from)
  const t = baseLang(to)
  if (!f || !t || f === t) return false
  return isBrowser ? (await chromeReady(f, t)) !== null : desktopPrepare(f, t)
}

/**
 * Translate one line. Returns the original when there is nothing to do or
 * nothing available — a subtitle in the wrong language beats no subtitle.
 */
export async function translateLine(text: string, from: string, to: string): Promise<string> {
  if (!text.trim()) return text
  const f = baseLang(from)
  const t = baseLang(to)
  if (!f || !t || f === t) return text

  if (isBrowser) {
    const instance = await chromeReady(f, t)
    if (!instance) return text
    try {
      return await instance.translate(text)
    } catch {
      return text
    }
  }

  try {
    // The main process resolves an empty string for every failure and every
    // timeout, so there is exactly one thing to check here.
    const out = await window.bell.translate.text(text, f, t)
    return out || text
  } catch {
    return text
  }
}

/**
 * The languages offered for reading.
 *
 * The four spoken where Zpot's classes are, then the rest of the country, then
 * the two anyone in the room is likely to share. Ordered by who is actually in
 * these classes rather than by speaker counts worldwide.
 */
export const SUBTITLE_LANGUAGES: readonly { tag: string; label: string }[] = [
  { tag: '', label: 'Original — no translation' },
  { tag: 'ta', label: 'தமிழ் — Tamil' },
  { tag: 'en', label: 'English' },
  { tag: 'hi', label: 'हिन्दी — Hindi' },
  { tag: 'te', label: 'తెలుగు — Telugu' },
  { tag: 'ml', label: 'മലയാളം — Malayalam' },
  { tag: 'kn', label: 'ಕನ್ನಡ — Kannada' },
  { tag: 'bn', label: 'বাংলা — Bengali' },
  { tag: 'mr', label: 'मराठी — Marathi' },
  { tag: 'gu', label: 'ગુજરાતી — Gujarati' },
  { tag: 'fr', label: 'Français' },
  { tag: 'es', label: 'Español' },
]
