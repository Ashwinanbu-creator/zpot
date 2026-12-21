import { env, pipeline } from '@huggingface/transformers'

/**
 * Bell's own translator, in a process of its own.
 *
 * ## Why this exists at all
 *
 * Chrome has a built-in Translator API that keeps small language models on the
 * device, and the web build uses it. The desktop app cannot: it is one of the
 * components Chromium fetches with a Google API key that only Chrome and Edge
 * carry — the same wall the Web Speech API runs into, and the reason speech.ts
 * exists beside this file. Upgrading Electron does not help. Measured on
 * Electron 44 (Chromium 152), with the feature flags set and a trusted user
 * gesture: `Translator.availability()` never resolves, for any language pair.
 *
 * So the desktop app carries its own model. Nothing is posted anywhere; a
 * classroom's sentences stay in the classroom, which is the better answer for
 * a school regardless of what Chrome can do.
 *
 * ## Why NLLB, and why one big model rather than several small ones
 *
 * The obvious cheap option is Helsinki's opus-mt pair — `en-mul` and `mul-en`,
 * about 120 MB each, translating anything through English. It was measured and
 * rejected. On the first sentence anybody tries it renders "Good afternoon" as
 * `सुसमाचार` ("gospel") in Hindi and `நல்ல மாலை` ("good evening") in Tamil, and
 * coming back the other way both `நல்ல மதியம்` and `शुभ दोपहर` arrive as "Good
 * value." and "Good morning.". Four of the languages Bell offers — Telugu,
 * Kannada, Marathi, Gujarati — are not in that model's supported list at all.
 * A subtitle that confidently says the wrong thing is worse than no subtitle,
 * because nobody in the room can tell.
 *
 * NLLB-200 distilled gets the same sentences right ("शुभ दोपहर।", "ಶುಭ
 * ಮಧ್ಯಾಹ್ನ", and both directions of "Good afternoon"), covers every language in
 * the menu directly with no pivot through English, and answers in 0.15–0.65 s
 * per sentence — comfortably inside the gap between one utterance and the next.
 * It costs about 900 MB, once, on the first class that turns subtitles on.
 * That is the trade: a large download in exchange for translations a teacher
 * can trust.
 */

/** transformers.js gives no type for the translation pipeline's callable. */
type Translator = (
  text: string,
  options: { src_lang: string; tgt_lang: string; max_new_tokens: number },
) => Promise<{ translation_text: string }[]>

const MODEL_ID = 'Xenova/nllb-200-distilled-600M'

/**
 * NLLB names languages by script as well as tongue, so the app's plain tags
 * have to be mapped rather than passed through.
 *
 * The list is wider than the menu in translate.ts on purpose: the *source* is
 * whatever Whisper detected, which is not limited to what Bell offers to read
 * in. A language missing here means the sentence is shown as spoken, which is
 * the right outcome — better the original than a guess.
 */
const FLORES: Record<string, string> = {
  en: 'eng_Latn',
  ta: 'tam_Taml',
  hi: 'hin_Deva',
  te: 'tel_Telu',
  ml: 'mal_Mlym',
  kn: 'kan_Knda',
  bn: 'ben_Beng',
  mr: 'mar_Deva',
  gu: 'guj_Gujr',
  pa: 'pan_Guru',
  or: 'ory_Orya',
  as: 'asm_Beng',
  ur: 'urd_Arab',
  ne: 'npi_Deva',
  si: 'sin_Sinh',
  fr: 'fra_Latn',
  es: 'spa_Latn',
  de: 'deu_Latn',
  it: 'ita_Latn',
  pt: 'por_Latn',
  ru: 'rus_Cyrl',
  ar: 'arb_Arab',
  zh: 'zho_Hans',
  ja: 'jpn_Jpan',
  ko: 'kor_Hang',
  id: 'ind_Latn',
  ms: 'zsm_Latn',
  th: 'tha_Thai',
  vi: 'vie_Latn',
  tr: 'tur_Latn',
  fa: 'pes_Arab',
  nl: 'nld_Latn',
  pl: 'pol_Latn',
}

type InMessage =
  | { type: 'open'; cacheDir: string; localModelPath?: string }
  | { type: 'prepare'; id: number; from: string; to: string }
  | { type: 'translate'; id: number; text: string; from: string; to: string }

type OutMessage =
  | { type: 'progress'; fraction: number }
  | { type: 'ok'; id: number; text: string }
  | { type: 'failed'; id: number; message: string }

function send(message: OutMessage) {
  process.parentPort?.postMessage(message)
}

let translator: Translator | null = null
let loading: Promise<Translator | null> | null = null

/**
 * Load the model once, and let every waiting caller share that one attempt.
 *
 * Both `prepare` and the first `translate` can arrive before anything is
 * loaded — the renderer warms the model up when a language is picked, but a
 * fast talker can beat it. Without the shared promise that is two simultaneous
 * loads of a 900 MB model.
 */
function ensureModel(): Promise<Translator | null> {
  if (translator) return Promise.resolve(translator)
  if (loading) return loading

  loading = (async () => {
    try {
      /**
       * Progress is reported per file and there are several, so `loaded` and
       * `total` are summed across whichever files are currently in flight
       * rather than taken from the newest event — otherwise the bar restarts
       * from zero each time a new file begins.
       */
      const seen = new Map<string, { loaded: number; total: number }>()
      const pipe = await pipeline('translation', MODEL_ID, {
        dtype: 'q8',
        /**
         * No arena — this is what stops the child process dying mid-sentence.
         *
         * ONNX Runtime's default CPU allocator is a BFC arena: it grabs memory
         * in large contiguous blocks and grows them geometrically. Electron's
         * child processes allocate through Chromium's PartitionAlloc, which
         * aborts the process on a refused allocation instead of returning null,
         * so the first arena extension big enough to be refused takes the whole
         * translator down with SIGTRAP — measured, in
         * `onnxruntime::BFCArena::Extend`, on a machine with 4 GB free and no
         * swap in use, so it was never really out of memory.
         *
         * Allocating per tensor instead costs a little speed and stays well
         * inside what the allocator will hand out.
         */
        session_options: { enableCpuMemArena: false },
        progress_callback: (progress: unknown) => {
          const p = progress as {
            status?: string
            file?: string
            loaded?: number
            total?: number
          }
          if (p.status !== 'progress' || !p.file || typeof p.loaded !== 'number') return
          seen.set(p.file, { loaded: p.loaded, total: p.total ?? 0 })
          let loadedAll = 0
          let totalAll = 0
          for (const v of seen.values()) {
            loadedAll += v.loaded
            totalAll += v.total
          }
          if (totalAll > 0) send({ type: 'progress', fraction: loadedAll / totalAll })
        },
      })
      translator = pipe as unknown as Translator
      send({ type: 'progress', fraction: 1 })
      return translator
    } catch (err) {
      console.error('[bell] translation model failed to load:', err)
      // Cleared so a later attempt can retry — a failed download on a flaky
      // line should not disable subtitles for the rest of the class.
      loading = null
      return null
    }
  })()

  return loading
}

async function translate(id: number, text: string, from: string, to: string) {
  const src = FLORES[from]
  const tgt = FLORES[to]
  if (!src || !tgt || src === tgt) {
    send({ type: 'failed', id, message: `no model path for ${from} -> ${to}` })
    return
  }

  const model = await ensureModel()
  if (!model) {
    send({ type: 'failed', id, message: 'model unavailable' })
    return
  }

  try {
    /**
     * Capped well above a spoken sentence.
     *
     * Left unbounded, a decoder that starts repeating itself — which NLLB does
     * occasionally on a half-heard fragment — runs until it hits the model's
     * own limit, and holds the queue for every sentence behind it.
     */
    const out = await model(text, { src_lang: src, tgt_lang: tgt, max_new_tokens: 256 })
    send({ type: 'ok', id, text: out[0]?.translation_text ?? '' })
  } catch (err) {
    send({ type: 'failed', id, message: err instanceof Error ? err.message : String(err) })
  }
}

process.parentPort?.on('message', (event: { data: InMessage }) => {
  const message = event.data
  switch (message.type) {
    case 'open':
      // The model ships inside Bell (Resources/models) so subtitles work for
      // anyone who installs it; userData is only a download fallback for a
      // build packed without models.
      env.cacheDir = message.cacheDir
      // Bell ships the model in Resources/models; the download folder is the fallback.
      if (message.localModelPath) env.localModelPath = message.localModelPath
      env.allowLocalModels = true
      env.allowRemoteModels = true
      break
    case 'prepare':
      void ensureModel().then((model) =>
        model
          ? // The main process compares against this exact string.
            send({ type: 'ok', id: message.id, text: 'ready' })
          : send({ type: 'failed', id: message.id, message: 'model unavailable' }),
      )
      break
    case 'translate':
      void translate(message.id, message.text, message.from, message.to)
      break
  }
})
