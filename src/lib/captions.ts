/**
 * Live captions — speech recognition on the speaker's own machine.
 *
 * Each person who can talk transcribes *themselves* and broadcasts the text
 * over the data channel. Nobody transcribes the room. That matters for three
 * reasons: the local microphone signal is far cleaner than a mixed, compressed
 * downlink; attribution is free, because whoever sent the packet is who said
 * it; and the work scales with the number of speakers rather than with the
 * number of listeners, which is the whole point in a class of a thousand.
 *
 * ---
 *
 * **What the recogniser actually is.**
 *
 * The Web Speech API — the only recogniser available without shipping a model.
 * In Chromium it is not on-device: audio goes to a **network** speech service.
 * It works in the packaged desktop app and in Chrome and Edge.
 *
 * That makes the network the realistic failure mode, not the platform. A
 * corporate proxy, a captive portal or a dropped link all produce the same
 * `network` error, and all of them come back. So failure here is split in two:
 *
 * - `onTrouble` — recoverable. The engine keeps retrying with a widening
 *   backoff and says so on screen, then clears the message the moment a result
 *   arrives. A blip mid-lesson must not cost captions for the rest of the hour.
 * - `onUnavailable` — terminal, and latched. No recogniser in this browser at
 *   all, or the microphone was refused. Retrying those achieves nothing.
 *
 * Getting that split wrong is worse than it sounds: Chromium ends a continuous
 * recognition session by itself every so often, so restarting is the *normal*
 * path through this class, not the exceptional one.
 *
 * Anyone needing captions on an air-gapped network, or unwilling to send audio
 * to a third party, should implement this same interface over a local model
 * (whisper.cpp, Vosk) or a self-hosted socket. Nothing else has to change — the
 * rest of the app only knows about `onResult`.
 */

type SpeechRecognitionAlternative = { transcript: string; confidence: number }
type SpeechRecognitionResult = {
  isFinal: boolean
  length: number
  [index: number]: SpeechRecognitionAlternative
}
type SpeechRecognitionEventLike = {
  resultIndex: number
  results: { length: number; [index: number]: SpeechRecognitionResult }
}
type SpeechRecognitionErrorLike = { error: string; message?: string }

type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  start(): void
  stop(): void
  abort(): void
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null
  onend: (() => void) | null
  onstart: (() => void) | null
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function recognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** Is there a recogniser at all? Says nothing about whether it will work. */
/**
 * Can this build caption the local person's own speech at all?
 *
 * Two different answers for two different engines: the desktop app carries its
 * own recogniser (window.bell.speech), a browser has the Web Speech API. Either
 * way, captions *from other people* arrive over the data channel and are never
 * affected by this.
 */
export function captionsSupported(): boolean {
  return recognitionCtor() !== null
}

/**
 * Languages offered in the picker.
 *
 * Kept short and regional on purpose: a long list of every tag Chromium will
 * accept is harder to use than eight a class here might actually be taught in.
 * The tag is what the recogniser is given; the label is what a person reads.
 */
export const CAPTION_LANGUAGES = [
  { tag: 'en-IN', label: 'English (India)' },
  { tag: 'en-US', label: 'English (US)' },
  { tag: 'ta-IN', label: 'Tamil' },
  { tag: 'hi-IN', label: 'Hindi' },
  { tag: 'te-IN', label: 'Telugu' },
  { tag: 'kn-IN', label: 'Kannada' },
  { tag: 'ml-IN', label: 'Malayalam' },
  { tag: 'mr-IN', label: 'Marathi' },
] as const

/** Base delay between restarts. Doubles per consecutive failure. */
const RESTART_DELAY_MS = 400

/**
 * Ceiling on the backoff.
 *
 * A service that is genuinely unreachable should cost a few attempts a minute,
 * not a hot loop — but the wait also has to stay short enough that captions are
 * back within a sentence or two of the network returning.
 */
const MAX_RESTART_DELAY_MS = 15_000

/** Consecutive failures before we admit on screen that something is wrong. */
const TROUBLE_AFTER_FAILURES = 3

/**
 * Why captions are not arriving, when the engine is still trying.
 *
 * A code rather than a sentence: the engine cannot tell a refused API key from
 * a dropped link — Chromium reports both as `network` — so it says what it saw
 * and the caller, which knows whether this is the desktop build or a browser,
 * decides what to tell the person.
 */
export type CaptionTrouble = 'unreachable' | null

export type CaptionEngineOptions = {
  lang: string
  /** Fires for every interim guess and every settled sentence. */
  onResult: (text: string, final: boolean) => void
  /** Recoverable. Called with a code, and again with `null` once captions recover. */
  onTrouble: (reason: CaptionTrouble) => void
  /**
   * Terminal. Fires at most once, and the engine is inert afterwards until
   * `start()` is called again — retrying would achieve nothing.
   */
  onUnavailable: (reason: string) => void
}

export class CaptionEngine {
  private recognition: SpeechRecognitionLike | null = null
  private opts: CaptionEngineOptions
  /** What the caller asked for, as opposed to whether the recogniser is live. */
  private wanted = false
  private failures = 0
  private restartTimer = 0
  private reportedUnavailable = false
  /** So recovery is announced only to someone who was told about the problem. */
  private reportedTrouble = false

  constructor(options: CaptionEngineOptions) {
    this.opts = options
  }

  get running() {
    return this.wanted
  }

  start() {
    if (this.wanted) return
    const Ctor = recognitionCtor()
    if (!Ctor) {
      this.fail('This browser has no speech recognition, so captions cannot be produced here.')
      return
    }
    this.wanted = true
    this.failures = 0
    this.reportedUnavailable = false
    this.reportedTrouble = false
    this.open(Ctor)
  }

  stop() {
    this.wanted = false
    window.clearTimeout(this.restartTimer)
    this.restartTimer = 0
    this.close()
  }

  private open(Ctor: SpeechRecognitionCtor) {
    const recognition = new Ctor()
    recognition.lang = this.opts.lang
    // Keep listening across sentences rather than stopping after each one.
    recognition.continuous = true
    // Interim results are what make captions feel live: the line updates as the
    // sentence is spoken instead of appearing whole, seconds late.
    recognition.interimResults = true
    recognition.maxAlternatives = 1

    recognition.onresult = (event) => {
      // A result that arrived is proof the service is reachable, so the backoff
      // resets and anything we said about it on screen is withdrawn. This is
      // the recovery path: nothing else clears a trouble message.
      this.failures = 0
      if (this.reportedTrouble) {
        this.reportedTrouble = false
        this.opts.onTrouble(null)
      }
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        const text = result[0]?.transcript?.trim()
        if (!text) continue
        this.opts.onResult(text, result.isFinal)
      }
    }

    recognition.onerror = (event) => {
      switch (event.error) {
        // Ordinary silence. Not a failure; `onend` restarts us.
        case 'no-speech':
        // We called stop()/abort() ourselves.
        case 'aborted':
          return
        case 'not-allowed':
        case 'service-not-allowed':
          this.wanted = false
          this.fail(
            'Captions need microphone access for speech recognition, and it was refused.',
          )
          return
        case 'audio-capture':
          this.wanted = false
          this.fail('No microphone was available for captions.')
          return
        default:
          // 'network' lands here — a proxy, a captive portal, a dropped link.
          // Counted, never fatal: every one of those comes back, and giving up
          // would cost captions for the rest of the class to save a few
          // retries.
          this.failures++
          return
      }
    }

    recognition.onend = () => {
      // Chromium ends a continuous session on its own every so often, and after
      // every error. Restarting is the normal path, not the exceptional one.
      if (!this.wanted) return

      // Say something once it stops looking like the ordinary churn above.
      if (this.failures >= TROUBLE_AFTER_FAILURES && !this.reportedTrouble) {
        this.reportedTrouble = true
        this.opts.onTrouble('unreachable')
      }

      /**
       * Come straight back when nothing was wrong.
       *
       * Chromium ends a continuous session by itself every so often — the
       * normal path, not a failure — and the old code still waited 400ms
       * before reopening. A session that ends mid-sentence therefore lost
       * about a word, and any unsettled interim was orphaned on every screen
       * until the TTL cleared it. Backoff still applies from the first real
       * failure onward, so a dead service is not hammered.
       */
      const delay =
        this.failures === 0
          ? 0
          : Math.min(MAX_RESTART_DELAY_MS, RESTART_DELAY_MS * 2 ** Math.min(this.failures, 6))
      this.restartTimer = window.setTimeout(() => {
        if (!this.wanted) return
        try {
          recognition.start()
        } catch {
          // Already started, or refused outright. `onend` will come round again.
          this.failures++
        }
      }, delay)
    }

    this.recognition = recognition
    try {
      recognition.start()
    } catch (err) {
      this.wanted = false
      this.fail(err instanceof Error ? err.message : 'Captions could not be started.')
    }
  }

  private close() {
    const recognition = this.recognition
    this.recognition = null
    if (!recognition) return
    recognition.onresult = null
    recognition.onerror = null
    recognition.onend = null
    try {
      recognition.abort()
    } catch {
      /* already dead */
    }
  }

  private fail(reason: string) {
    this.close()
    if (this.reportedUnavailable) return
    this.reportedUnavailable = true
    this.opts.onUnavailable(reason)
  }
}

/* ------------------------------------------------------------------ *
 * Transcript
 * ------------------------------------------------------------------ */

export type TranscriptLine = {
  /** Milliseconds from the start of the recording, pauses already removed. */
  offsetMs: number
  from: string
  text: string
}

function vttTime(ms: number) {
  const total = Math.max(0, Math.floor(ms))
  const h = Math.floor(total / 3_600_000)
  const m = Math.floor((total % 3_600_000) / 60_000)
  const s = Math.floor((total % 60_000) / 1000)
  const milli = total % 1000
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(milli, 3)}`
}

/**
 * Turn settled caption lines into WebVTT, saved next to the recording.
 *
 * Worth doing even though the captions are never burned into the picture: a
 * `.vtt` beside the `.webm` is what makes an hour of class searchable, and
 * every video player picks it up automatically from the matching filename.
 *
 * Each line runs until the next one starts, clamped to a readable window —
 * speech recognition gives no end time, and a caption that lingers for the
 * whole of a long silence looks broken.
 */
export function toWebVtt(lines: TranscriptLine[]): string {
  if (lines.length === 0) return ''
  const MIN_MS = 1200
  const MAX_MS = 8000

  const cues = lines.map((line, i) => {
    const next = lines[i + 1]
    const gap = next ? next.offsetMs - line.offsetMs : MAX_MS
    const duration = Math.min(MAX_MS, Math.max(MIN_MS, gap))
    const start = vttTime(line.offsetMs)
    const end = vttTime(line.offsetMs + duration)
    // `<v Name>` is WebVTT's speaker tag; players show it as an attribution.
    return `${i + 1}\n${start} --> ${end}\n<v ${line.from}>${line.text}`
  })

  return `WEBVTT\n\n${cues.join('\n\n')}\n`
}
