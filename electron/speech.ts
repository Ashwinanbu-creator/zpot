import path from 'node:path'

import { env, pipeline, Tensor } from '@huggingface/transformers'
import * as ort from 'onnxruntime-node'

/**
 * Bell's own speech recogniser, in a process of its own.
 *
 * ## Why this exists at all
 *
 * Chromium's Web Speech API is not on-device: it posts audio to Google's
 * speech service with an API key compiled into the browser. Chrome and Edge
 * carry such a key; Electron does not, and there is none in Bell's framework
 * to find. So in the desktop app every request was refused and surfaced as a
 * `network` error on a perfectly good network — measured, not assumed: the
 * packaged app fires `start`, then `error:network`, then `end`, every time.
 *
 * This replaces it with Whisper, running on the machine, with no service to
 * reach and no audio leaving the building — which in a classroom is the better
 * answer anyway.
 *
 * ## Why a utilityProcess rather than the renderer or the main process
 *
 * Not the renderer: `navigator.gpu` is undefined in Electron 33 even with the
 * WebGPU flags set, and `SharedArrayBuffer` is off by default, so a renderer
 * engine would be single-threaded WASM competing for the same process that
 * composites the shared workspace at 1080p30. Not the main process either: a
 * decode that overruns would stall every IPC call in the app, including the
 * ones writing a recording to disk.
 *
 * A utilityProcess is a Node process with the native ONNX Runtime available,
 * its own threads, and its own crash domain. If recognition falls over, the
 * class does not.
 *
 * ## The contract
 *
 * In:  { type: 'open', modelId, language, localModelPath, cacheDir, allowDownload }
 *      { type: 'audio', pcm }   — 16 kHz mono float32, one utterance or a
 *                                 growing prefix of one; see localWhisper.ts
 *      { type: 'close' }
 * Out: { type: 'ready' } | { type: 'progress', loaded, total }
 *      { type: 'text', text, final } | { type: 'rtf', value }
 *      { type: 'failed', reason, fatal }
 */

type OpenMessage = {
  type: 'open'
  modelId: string
  language: string
  /** 'film': dialogue under music and effects, from a watch party's film. */
  mode?: 'speech' | 'film'
  localModelPath: string
  cacheDir: string
  allowDownload: boolean
}

type InMessage =
  | OpenMessage
  | { type: 'audio'; pcm: Float32Array; final: boolean; seq?: number }
  | { type: 'close' }

type OutMessage =
  | { type: 'ready' }
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'text'; text: string; final: boolean }
  | { type: 'rtf'; value: number }
  /** Answer to a numbered piece (film read-ahead): always sent, empty when nothing was said. */
  | { type: 'done'; seq: number; text: string; lang: string; parts: { s: number; e: number; text: string }[] }
  | { type: 'failed'; reason: string; fatal: boolean }

/**
 * Things Whisper says when it is given no speech.
 *
 * This is not a quirk of our setup — it is the best-known failure mode of the
 * model. Handed silence or room noise it does not return nothing; it returns
 * the most likely thing to follow silence in its training data, which was
 * hours of video whose quiet moments were people saying "thank you" or the
 * uploader saying "thanks for watching". A classroom full of shuffling and
 * distant chatter produces these all day.
 *
 * The VAD below is the real defence and this is the backstop for what slips
 * past it. Matched case-insensitively against the whole utterance, so a real
 * sentence that merely contains "thank you" is never dropped.
 */
const HALLUCINATIONS = new Set([
  'thank you',
  'thank you.',
  'thanks',
  'thank you very much',
  'thanks for watching',
  'thanks for watching!',
  'thank you for watching',
  'okay',
  'okay.',
  'ok',
  'okay, everybody',
  'okay, everybody.',
  'bye',
  'bye.',
  'you',
  'yeah',
  'mm',
  'mm-hmm',
  'uh',
  'um',
  'so',
  '.',
  '...',
  '[music]',
  '[silence]',
  '♪',
  '♪♪',
])

/**
 * Silero says how likely a frame is speech. Below this, it is not.
 *
 * Raised from 0.6 after a classroom test: digital silence was already being
 * rejected, but a room with a fan, a corridor outside and a laptop on a desk
 * is not silence, and at 0.6 enough of that noise scored as speech to keep
 * Whisper busy inventing sentences. 0.75 costs the first syllable of a very
 * quiet talker and buys back every false line.
 */
const SPEECH_PROB = 0.75
/** This much voiced audio admits an utterance on duration alone. */
const MIN_VOICED_MS = 700
/**
 * A shorter utterance is admitted only if it is densely voiced — see the two
 * tests where this is used. 400 ms is about the length of "yes" or "வணக்கம்",
 * and 0.6 is well above what an idling room produces.
 */
const SHORT_VOICED_MS = 400
const SHORT_VOICED_RATIO = 0.6
/**
 * ...and this much of it, proportionally.
 *
 * Duration alone is not enough. Twelve seconds of room noise will accumulate
 * 700 ms of frames that scrape over the threshold somewhere, while a real
 * sentence is voiced for most of its length. Requiring a *share* of the
 * utterance is what separates the two, and it is the single most effective
 * gate here.
 */
const MIN_VOICED_RATIO = 0.35
/** Silero v5 works in 512-sample frames at 16 kHz. */
const VAD_FRAME = 512

/**
 * One pipeline, held for the life of the process.
 *
 * Loading Whisper takes a few seconds and tens of megabytes of RSS, so it is
 * built once per language and kept. A language change tears the whole process
 * down rather than juggling two models in one.
 */
let asr: ((pcm: Float32Array, options: Record<string, unknown>) => Promise<unknown>) | null = null
let vad: ort.InferenceSession | null = null
let language = 'english'
let mode: 'speech' | 'film' = 'speech'

/**
 * Real language detection.
 *
 * transformers.js does not detect: with no language given it quietly assumes
 * English, so Tamil or Hindi speech came back *translated* into English (and a
 * Tamil reader then got English translated back into Tamil). Measured, not
 * assumed. So "detect" is done here: one decoder step from start-of-transcript
 * and the most likely of Bell's languages wins. About 0.4 s per check.
 */
const DETECT = ['en', 'ta', 'hi', 'te', 'ml', 'kn', 'mr', 'bn', 'gu'] as const
const WHISPER_NAME: Record<string, string> = {
  en: 'english', ta: 'tamil', hi: 'hindi', te: 'telugu', ml: 'malayalam',
  kn: 'kannada', mr: 'marathi', bn: 'bengali', gu: 'gujarati',
}
/** The last language heard, reused for interims (no time to check those). */
let heard = 'english'
/** Films stay in one language: after three agreeing checks it is locked. */
let streak = 0
let sinceCheck = 0

type AsrInternals = {
  tokenizer: { model: { tokens_to_ids: Map<string, number> } }
  processor: (pcm: Float32Array) => Promise<{ input_features: unknown }>
  model: (inputs: Record<string, unknown>) => Promise<{ logits: { data: Float32Array; dims: number[] } }>
}

async function detectLanguage(pcm: Float32Array): Promise<string> {
  const a = asr as unknown as AsrInternals
  const ids = a.tokenizer.model.tokens_to_ids
  const sot = ids.get('<|startoftranscript|>')
  if (sot === undefined) return heard
  const { input_features } = await a.processor(pcm)
  const out = await a.model({
    input_features,
    decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]),
  })
  const V = out.logits.dims[out.logits.dims.length - 1]
  const last = out.logits.data.slice(out.logits.data.length - V)
  let best = 'en'
  let bestScore = -Infinity
  for (const code of DETECT) {
    const id = ids.get(`<|${code}|>`)
    if (id !== undefined && last[id] > bestScore) {
      bestScore = last[id]
      best = code
    }
  }
  return WHISPER_NAME[best]
}

/** Which language to transcribe this utterance in. */
async function languageFor(pcm: Float32Array, final: boolean): Promise<string> {
  if (language) return language // the host chose one
  // A locked film language is trusted for in-progress guesses; otherwise even a
  // guess is checked, or a Tamil line flashes up translated into English first.
  if (mode === 'film' && streak >= 3) return final && ++sinceCheck % 10 === 0 ? detectAndRemember(pcm) : heard
  return detectAndRemember(pcm, final)
}

async function detectAndRemember(pcm: Float32Array, final = true): Promise<string> {
  const found = await detectLanguage(pcm).catch(() => heard)
  // Only settled sentences count towards locking a film's language.
  if (final) streak = found === heard ? streak + 1 : 1
  heard = found
  return found
}
/** One decode at a time. An interim that arrives while busy is dropped. */
let busy = false
/** The last thing said, so a model looping on noise cannot repeat itself. */
let lastFinal = ''

function send(message: OutMessage) {
  process.parentPort?.postMessage(message)
}

/**
 * How much of this audio is actually somebody speaking.
 *
 * Silero is a 2 MB model that answers exactly one question — is this frame
 * speech — and answers it far better than any loudness threshold can, because
 * a classroom's background is loud. Running it before Whisper is what stops
 * the hallucinations: the model never sees audio that has no voice in it.
 */
async function voicedMs(pcm: Float32Array): Promise<{ ms: number; peak: number; first: number; last: number }> {
  if (!vad) return { ms: Number.POSITIVE_INFINITY, peak: 1, first: 0, last: pcm.length / 16000 }
  // Silero is stateful across frames within one utterance.
  // Typed loosely on purpose: Silero hands its state straight back to us as a
  // generic Tensor, and narrowing it to float32 every lap costs a cast per
  // frame for nothing.
  let state: ort.Tensor = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128])
  const sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), [])
  let frames = 0
  let peak = 0
  let first = -1
  let last = -1
  for (let at = 0; at + VAD_FRAME <= pcm.length; at += VAD_FRAME) {
    const frame = new ort.Tensor('float32', pcm.slice(at, at + VAD_FRAME), [1, VAD_FRAME])
    const out = await vad.run({ input: frame, state, sr } as unknown as ort.InferenceSession.FeedsType)
    const prob = Number((out.output.data as Float32Array)[0])
    // Carried forward: Silero's judgement of this frame depends on the last.
    state = out.stateN as ort.Tensor
    // Dialogue under a film's music scores lower than a voice at a microphone.
    if (prob >= (mode === 'film' ? 0.5 : SPEECH_PROB)) {
      frames++
      if (first < 0) first = at
      last = at + VAD_FRAME
    }
    if (prob > peak) peak = prob
  }
  return { ms: (frames * VAD_FRAME) / 16, peak, first: Math.max(0, first) / 16000, last: Math.max(0, last) / 16000 }
}

async function open(message: OpenMessage) {
  // Bundled models first, and no network unless the caller asked for it: an
  // offline classroom should fail in a second with a clear reason rather than
  // stall for thirty on a fetch that cannot succeed.
  env.localModelPath = message.localModelPath
  env.cacheDir = message.cacheDir
  env.allowLocalModels = true
  env.allowRemoteModels = message.allowDownload
  language = message.language
  mode = message.mode ?? 'speech'
  heard = 'english'
  streak = 0
  sinceCheck = 0

  try {
    // The voice detector first: it is small, it loads in milliseconds, and
    // without it Whisper would be fed room noise.
    try {
      vad = await ort.InferenceSession.create(
        path.join(message.localModelPath, 'onnx-community', 'silero-vad', 'onnx', 'model.onnx'),
      )
    } catch (err) {
      // Not fatal — captions still work, they are just more credulous about
      // silence — but worth saying out loud rather than degrading quietly.
      console.error('[bell] voice detection unavailable:', err)
      vad = null
    }

    asr = (await pipeline('automatic-speech-recognition', message.modelId, {
      dtype: 'q8',
      progress_callback: (progress: unknown) => {
        const p = progress as { status?: string; loaded?: number; total?: number }
        if (p.status === 'progress' && typeof p.loaded === 'number') {
          send({ type: 'progress', loaded: p.loaded, total: p.total ?? 0 })
        }
      },
    })) as unknown as typeof asr

    send({ type: 'ready' })
  } catch (err) {
    send({
      type: 'failed',
      reason: err instanceof Error ? err.message : String(err),
      // Nothing the caller can do about a model that will not load, so this is
      // terminal rather than something to retry into.
      fatal: true,
    })
  }
}

type AsrOut = { text?: string; chunks?: { timestamp: [number, number | null]; text: string }[] }
/** A stretch of 2-15 characters repeated four or more times in a row. */
const LOOPED = /(.{2,15}?)\1{3,}/u
/** Timings of the last piece, for the film read-ahead. */
let lastChunks: { s: number; e: number | null; text: string }[] = []
let lastVoice = { first: 0, last: 0 }

/** The Whisper language name of the last piece transcribed. */
let lastSpoken = 'english'

async function transcribe(pcm: Float32Array, final: boolean, numbered = false): Promise<string> {
  if (!asr) return ''
  // Interims are skipped rather than queued: each supersedes the last, so a
  // backlog would only put stale text on screen. Finals are the transcript and
  // are worth waiting for, so they are allowed to run even while busy is set.
  if (busy && !final) return ''
  busy = true
  const startedAt = Date.now()
  try {
    /**
     * Refuse audio that has no voice in it.
     *
     * This is the fix for captions appearing while nobody spoke. The renderer's
     * loudness gate cannot tell a voice from a noisy room; this can, and it
     * runs in about a millisecond per second of audio.
     */
    const voice = await voicedMs(pcm)
    const heldMs = (pcm.length / 16000) * 1000
    const ratio = heldMs > 0 ? voice.ms / heldMs : 0

    /**
     * Two ways in, because duration alone cannot separate the two things that
     * matter here.
     *
     * Holding every utterance to 700 ms of voiced audio keeps the room out, and
     * also throws away "Good afternoon" — a real sentence with about 600 ms of
     * voice in it. Dropping the bar to 450 ms let the short greetings through
     * and, measured on a real microphone in an office, let Whisper invent whole
     * paragraphs from the background: "Kumbhavishaya Kachna, that night will be
     * the night of the village". A caption that confidently reports something
     * nobody said is worse than a missing one, because nobody in the room can
     * tell.
     *
     * What actually separates them is not how much voice there is but how
     * *densely packed* it is. Somebody speaking a short sentence into their own
     * microphone produces a burst that is voiced nearly end to end. A room that
     * happens to contain a distant conversation, a chair and a fan produces
     * voiced fragments scattered through mostly-unvoiced audio. So a long
     * utterance may be sparse, and a short one has to be dense.
     */
    /**
     * Film dialogue sits under music and effects, so Silero is less sure of
     * it and it is spread through the clip rather than packed: a lower bar,
     * judged on voiced time alone. A score with nobody talking still scores
     * near zero and stays out.
     */
    const film = mode === 'film'
    const longEnough = film
      ? voice.ms >= 450
      : voice.ms >= MIN_VOICED_MS && ratio >= MIN_VOICED_RATIO
    const shortButDense = !film && voice.ms >= SHORT_VOICED_MS && ratio >= SHORT_VOICED_RATIO
    if (voice.peak < (film ? 0.6 : SPEECH_PROB) || !(longEnough || shortButDense)) {
      busy = false
      return ''
    }

    const spoken = await languageFor(pcm, final)
    lastSpoken = spoken
    const result = (await asr(pcm, {
      /**
       * The language comes from detection (see languageFor) or the host's
       * choice. Forcing the wrong one is worse than useless: told to expect
       * Tamil, Whisper renders an English sentence as Tamil-ish syllables.
       */
      // Always transcribe in the language actually spoken (never translate).
      language: spoken,
      task: 'transcribe' as const,
      // The utterance is already endpointed on silence by the caller, so
      // Whisper's own chunking never has to guess where a sentence ends.
      chunk_length_s: 30,
      // Bell shows one line at a time; a runaway generation is a stalled
      // caption, not a longer one.
      max_new_tokens: 128,
      // Film read-ahead wants where each line falls inside the piece.
      return_timestamps: numbered,
      // Without this the model carries its own previous output forward as
      // context, which is exactly how a single hallucination turns into a
      // paragraph of them.
      condition_on_previous_text: false,
    })) as AsrOut | AsrOut[]

    const out = Array.isArray(result) ? result[0] : result
    const text = out?.text ?? ''
    lastVoice = voice
    lastChunks = (out?.chunks ?? []).map((c) => ({ s: c.timestamp[0] ?? 0, e: c.timestamp[1], text: c.text.trim() }))
    const trimmed = text.trim()
    const plain = trimmed.toLowerCase().replace(/\s+/g, ' ')

    // Whatever the voice detector let through, these are not sentences.
    if (!trimmed || HALLUCINATIONS.has(plain)) {
      busy = false
      return ''
    }
    /**
     * Whisper narrates silence rather than admitting to it.
     *
     * Trained on subtitle files, it has learnt that quiet passages are written
     * as stage directions, so marginal audio comes back as "[Music]",
     * "(silence)", "♪♪♪" — or, in a Tamil class, "[அது]". The HALLUCINATIONS
     * list cannot keep up with this: the bracketed vocabulary is open-ended and
     * changes with the language being spoken.
     *
     * The shape is the giveaway and it is language-independent. Nobody speaks a
     * sentence that is entirely inside brackets, so a line that is nothing but
     * a bracketed phrase is an artefact however plausible the words look.
     */
    if (/^[[({<♪"'*_-]+[^\])}>]*[\])}>♪"'*_.-]+$/.test(trimmed) && /^[[({<♪]/.test(trimmed)) {
      busy = false
      return ''
    }
    /**
     * A single character is never worth putting on a class's screen.
     *
     * Whisper answers marginal audio with one glyph — a full stop, a Tamil
     * vowel, a stray "a" — far more often than anybody says a one-letter
     * sentence. Two is the smallest thing a person actually says.
     */
    if (trimmed.length < 2) {
      busy = false
      return ''
    }
    /**
     * And a model stuck in a loop repeats one short word.
     *
     * "மம் மம் மம்" and "you you you" are the same failure wearing different
     * scripts, so this counts distinct words rather than matching any list:
     * three or more words that are all the same is not a sentence.
     */
    const words = plain.split(' ').filter(Boolean)
    if (words.length >= 3 && new Set(words).size === 1) {
      busy = false
      return ''
    }
    // Stuck decoding: one short stretch repeated over and over
    // ("செய்துவிட்டுவிட்டுவிட்டு…"). Real speech never does that.
    if (LOOPED.test(trimmed)) {
      busy = false
      return ''
    }
    // A model looping on noise repeats itself verbatim. A person does not
    // finish two consecutive sentences identically either.
    if (final && !numbered && plain === lastFinal) {
      busy = false
      return ''
    }
    if (final) lastFinal = plain

    if (!numbered) send({ type: 'text', text: trimmed, final })
    // How far behind real time we are, so the caller can back off before the
    // captions turn into a transcript arriving a minute late.
    send({
      type: 'rtf',
      value: (Date.now() - startedAt) / Math.max(1, (pcm.length / 16000) * 1000),
    })
    return trimmed
  } catch (err) {
    send({
      type: 'failed',
      reason: err instanceof Error ? err.message : String(err),
      fatal: false,
    })
    return ''
  } finally {
    busy = false
  }
}

process.parentPort?.on('message', (event: { data: InMessage }) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  switch (message.type) {
    case 'open':
      void open(message)
      return
    case 'audio': {
      const seq = message.seq
      if (seq === undefined) {
        void transcribe(message.pcm, message.final)
        return
      }
      void transcribe(message.pcm, true, true).then((text) =>
        send({
          type: 'done',
          seq,
          text,
          lang: text ? lastSpoken : '',
          // Each line's place in the piece, tightened to where a voice was heard
          // (Whisper's own first timestamp is nearly always 0.0).
          parts: text
            ? lastChunks
                .filter((c) => c.text && !LOOPED.test(c.text))
                .map((c, i, all) => ({
                  s: i === 0 ? Math.max(c.s, lastVoice.first - 0.1) : c.s,
                  e: i === all.length - 1 ? Math.min(c.e ?? lastVoice.last, lastVoice.last + 0.2) : (c.e ?? c.s + 2),
                  text: c.text,
                }))
            : [],
        }),
      )
      return
    }
    case 'close':
      asr = null
      process.exit(0)
  }
})
