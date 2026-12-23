import type { CaptionEngineOptions } from './captions'
import type { SpeechEvent } from '../types'

/**
 * Captions in the desktop app, recognised on this machine.
 *
 * ## Why there are two engines
 *
 * A browser has the Web Speech API. Electron has the same object and it does
 * not work: Chromium's recogniser posts audio to Google's service using an API
 * key compiled into the browser, and Electron carries none. Measured in the
 * packaged app, every attempt goes `start` → `error: network` → `end` on a
 * perfectly good connection. That is not a bug anyone can configure away.
 *
 * So the desktop app carries Whisper instead. This class is the half that
 * lives in the window: it opens the microphone, decides where one utterance
 * ends and the next begins, and hands 16 kHz mono audio to the process that
 * does the recognising. It presents exactly the interface the browser engine
 * does, so `useCaptions` and everything above it never learns which one it got.
 *
 * ## Why the endpointing is here and the voice detection is there
 *
 * Splitting a stream into sentences needs nothing clever — a drop in loudness
 * for long enough is a gap between utterances, and that is cheap to compute on
 * every frame. Deciding whether a stretch of audio contains a *voice* is a
 * different question, it needs a model, and getting it wrong fills the class's
 * screen with "thank you" — so it belongs next to Whisper, in speech.ts, where
 * the model already is.
 */

/** Whisper's input rate. Everything here is in these samples. */
const RATE = 16_000
/**
 * Quiet enough for long enough, and the sentence is over.
 *
 * This is the first and largest part of the wait between saying something and
 * reading it translated: nothing is transcribed, and so nothing is translated,
 * until the sentence has been declared finished. Whisper then takes a few
 * hundred milliseconds and the translator about the same, so every 100 ms here
 * is 100 ms of subtitle lag for the whole class.
 *
 * 600 ms, and the floor is set by something other than taste.
 *
 * It was dropped to 450 to cut the lag, and that silently broke short
 * sentences. 450 ms is *not* longer than the pause inside "Hello everyone" or
 * "Good afternoon", so the utterance was ended mid-sentence and sent as two
 * fragments — and each fragment was then too short to clear the voiced-audio
 * gate next to Whisper, so both were discarded and nothing appeared at all.
 * Long sentences survived, which made it look like subtitles worked
 * intermittently rather than that short ones were being dropped.
 *
 * So this value is bounded below by the longest pause a person leaves *within*
 * a sentence, not by how fast we would like to be. 600 ms clears that, keeps
 * 100 ms of the saving, and is paired with a lower MIN_VOICED_MS in speech.ts —
 * the two have to be tuned together, which is the mistake that caused this.
 */
const SILENCE_MS = 600
/**
 * Above this RMS counts as somebody talking.
 *
 * This is only the first of two gates — the voice detector next to Whisper is
 * the one that can tell a voice from a noise — but it decides whether an
 * utterance *starts* at all, and starting one on room tone means handing the
 * model twelve seconds of fan and asking what was said. Raised from 0.006
 * after a class where nobody was speaking and subtitles appeared anyway.
 */
const SPEAK_RMS = 0.014
/**
 * And it has to stay up for this many frames running.
 *
 * A door, a cough, a chair — all of them clear the threshold for one frame.
 * Speech does not stop after 10 ms, so requiring three consecutive frames
 * costs nothing real and rejects every impulse.
 */
const SPEAK_FRAMES = 3
/** A running guess goes out this often while somebody is still speaking. */
const INTERIM_EVERY_MS = 1500
/** Nobody speaks one sentence for this long. Forces a decode so captions keep up. */
const MAX_UTTERANCE_MS = 12_000
/** Below this an utterance is a cough, not a sentence. */
const MIN_UTTERANCE_MS = 350

type TrackProcessorCtor = new (init: { track: MediaStreamTrack }) => {
  readable: ReadableStream<AudioData>
}

function trackProcessor(): TrackProcessorCtor | null {
  const w = globalThis as unknown as { MediaStreamTrackProcessor?: TrackProcessorCtor }
  return w.MediaStreamTrackProcessor ?? null
}

/** Is there a local recogniser in this build at all? */
export function localCaptionsSupported(): boolean {
  // The web platform shim exposes no-op speech methods for IPC compatibility.
  return window.bell?.platform !== 'web' && Boolean(window.bell?.speech) && trackProcessor() !== null
}

export type LocalCaptionOptions = CaptionEngineOptions & {
  /** Model download progress, 0..1, while it is being fetched for the first time. */
  onProgress?: (fraction: number) => void
  /**
   * Listen to this track instead of the microphone: a watch party's film.
   * Only the film's sound is captioned, never anybody's microphone.
   */
  track?: MediaStreamTrack
  /** 'film' tunes endpointing for dialogue under music and effects. */
  mode?: 'speech' | 'film'
}

/**
 * Film timings. Music rarely falls silent, so a sentence is cut after 4.5 s at
 * the latest and a short dip counts as a gap: subtitles stay close to the
 * picture instead of waiting for a quiet that never comes.
 */
const FILM = { silenceMs: 320, maxMs: 4_500, speakRms: 0.02 }

export class LocalCaptionEngine {
  private opts: LocalCaptionOptions
  private wanted = false
  private stream: MediaStream | null = null
  private reader: ReadableStreamDefaultReader<AudioData> | null = null
  private offEvent: (() => void) | null = null

  /** The utterance so far. */
  private buffer: Float32Array[] = []
  private samples = 0
  private voiced = false
  /** Consecutive frames above the threshold; see SPEAK_FRAMES. */
  private loudFrames = 0
  private quietSince = 0
  private lastInterim = 0
  private ready = false

  constructor(options: LocalCaptionOptions) {
    this.opts = options
  }

  get running() {
    return this.wanted
  }

  start() {
    if (this.wanted) return
    if (!localCaptionsSupported()) {
      this.opts.onUnavailable('This build has no local recogniser.')
      return
    }
    this.wanted = true
    this.ready = false
    void this.open()
  }

  stop() {
    this.wanted = false
    this.offEvent?.()
    this.offEvent = null
    void this.reader?.cancel().catch(() => undefined)
    this.reader = null
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    this.reset()
    window.bell?.speech?.close()
  }

  private reset() {
    this.buffer = []
    this.samples = 0
    this.voiced = false
    this.loudFrames = 0
    this.quietSince = 0
    this.lastInterim = 0
  }

  private async open() {
    this.offEvent = window.bell.speech.on((event) => this.onEvent(event as SpeechEvent))

    try {
      // `sampleRate` is a request, not a promise — whatever arrives is measured
      // below and resampled if it has to be.
      this.stream = this.opts.track
        ? new MediaStream([this.opts.track.clone()])
        : await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: RATE,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
    } catch (err) {
      this.opts.onUnavailable(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'The microphone was refused, so your speech cannot be captioned.'
          : 'The microphone could not be opened for captions.',
      )
      this.wanted = false
      return
    }

    // The language the model is told to expect. Whisper takes a name, not a tag.
    if (!this.wanted) {
      this.stream.getTracks().forEach((track) => track.stop())
      this.stream = null
      return
    }
    const opened = await window.bell.speech.open(whisperLanguage(this.opts.lang), this.opts.mode ?? 'speech').catch(() => false)
    if (!opened && this.wanted) {
      this.stop()
      this.opts.onUnavailable('Speech recognition could not start. Turn subtitles off and back on to retry.')
      return
    }
    if (!this.wanted) return

    const Processor = trackProcessor()
    const track = this.stream.getAudioTracks()[0]
    if (!Processor || !track) {
      this.opts.onUnavailable('This build cannot read microphone audio for captions.')
      return
    }
    try {
      this.reader = new Processor({ track }).readable.getReader()
    } catch {
      this.stop()
      this.opts.onUnavailable('This device could not read the caption audio track.')
      return
    }
    void this.pump()
  }

  /** Read audio frames for as long as somebody wants captions. */
  private async pump() {
    const reader = this.reader
    if (!reader) return
    while (this.wanted) {
      let result
      try {
        result = await reader.read()
      } catch {
        return
      }
      if (result.done) return
      const frame = result.value
      try {
        this.consume(frame)
      } finally {
        frame.close()
      }
    }
  }

  private consume(frame: AudioData) {
    const count = frame.numberOfFrames
    const raw = new Float32Array(count)
    // Plane 0 of a mono track. `f32-planar` is what Chromium gives for audio.
    frame.copyTo(raw, { planeIndex: 0, format: 'f32-planar' })
    const pcm = frame.sampleRate === RATE ? raw : downsample(raw, frame.sampleRate, RATE)

    let sum = 0
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i]
    const rms = Math.sqrt(sum / Math.max(1, pcm.length))
    const now = performance.now()

    this.buffer.push(pcm)
    this.samples += pcm.length

    const film = this.opts.mode === 'film'
    if (rms >= (film ? FILM.speakRms : SPEAK_RMS)) {
      this.loudFrames++
      if (!this.voiced && this.loudFrames >= SPEAK_FRAMES) {
        this.voiced = true
        this.lastInterim = now
      }
      this.quietSince = 0
    } else if (this.voiced) {
      this.loudFrames = 0
      if (this.quietSince === 0) this.quietSince = now
      if (now - this.quietSince >= (film ? FILM.silenceMs : SILENCE_MS)) {
        this.flush(true)
        return
      }
    } else {
      this.loudFrames = 0
      /**
       * Nothing said yet, so the buffer is only room tone.
       *
       * Kept short rather than emptied: Whisper needs the moment *before* a
       * word starts or it clips the first syllable, and a quarter of a second
       * is enough of a run-up.
       */
      this.trimTo(RATE / 4)
      return
    }

    const heldMs = (this.samples / RATE) * 1000
    if (heldMs >= (film ? FILM.maxMs : MAX_UTTERANCE_MS)) {
      this.flush(true)
      return
    }
    if (this.ready && now - this.lastInterim >= INTERIM_EVERY_MS) {
      this.lastInterim = now
      this.flush(false)
    }
  }

  /** Hand the utterance over. A final one also clears the buffer. */
  private flush(final: boolean) {
    const heldMs = (this.samples / RATE) * 1000
    if (!this.ready || !this.voiced || heldMs < MIN_UTTERANCE_MS) {
      if (final) this.reset()
      return
    }
    const pcm = new Float32Array(this.samples)
    let at = 0
    for (const chunk of this.buffer) {
      pcm.set(chunk, at)
      at += chunk.length
    }
    window.bell.speech.audio(pcm, final)
    if (final) this.reset()
  }

  /** Drop everything but the last `keep` samples. */
  private trimTo(keep: number) {
    while (this.samples > keep && this.buffer.length > 1) {
      const dropped = this.buffer.shift()
      this.samples -= dropped?.length ?? 0
    }
  }

  private onEvent(event: SpeechEvent) {
    switch (event.type) {
      case 'ready':
        this.ready = true
        this.opts.onTrouble(null)
        this.opts.onProgress?.(1)
        return
      case 'progress':
        this.opts.onProgress?.(event.total > 0 ? event.loaded / event.total : 0)
        return
      case 'text':
        this.opts.onResult(event.text, event.final)
        return
      case 'rtf':
        return
      case 'failed':
        if (event.fatal) {
          this.stop()
          this.opts.onUnavailable(event.reason)
        } else {
          this.opts.onTrouble('unreachable')
        }
        return
    }
  }
}

/**
 * Whisper wants a language name, the picker speaks BCP-47.
 *
 * Unknown tags fall back to English rather than being passed through: the
 * model rejects a name it does not know, and losing captions is worse than
 * recognising an Indian-English sentence as English.
 */
function whisperLanguage(tag: string): string {
  // The picker's "detect automatically" — the model is told nothing and works
  // it out per utterance, which is what a bilingual classroom needs.
  if (tag === 'auto') return ''
  const base = (tag || '').split('-')[0].toLowerCase()
  const names: Record<string, string> = {
    en: 'english',
    ta: 'tamil',
    hi: 'hindi',
    te: 'telugu',
    kn: 'kannada',
    ml: 'malayalam',
    mr: 'marathi',
    bn: 'bengali',
    gu: 'gujarati',
  }
  return names[base] ?? 'english'
}

/**
 * Crude, and right for this.
 *
 * Microphones hand over 44.1 or 48 kHz; Whisper wants 16. Picking the nearest
 * sample rather than filtering first will alias anything above 8 kHz, which in
 * speech is consonant hiss — and the model was trained on 16 kHz audio that had
 * the same thing done to it. A proper resampler would cost more than it buys.
 */
function downsample(input: Float32Array, from: number, to: number): Float32Array {
  const ratio = from / to
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i++) out[i] = input[Math.floor(i * ratio)]
  return out
}
