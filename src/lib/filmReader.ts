/**
 * Film subtitles made *ahead* of the picture.
 *
 * Live captioning is always late: a sentence has to finish before it can be
 * transcribed, then translated, so the words land seconds after they were
 * spoken. In a watch party the host has the film file itself, so there is no
 * need to wait for it. A second, hidden copy of the film plays its sound —
 * silently, straight into Whisper — running ahead of what everyone is
 * watching. Each line is ready (and translated) before its moment comes, and
 * is shown exactly when it is spoken.
 *
 * ## Reading faster than real time, without hurting accuracy
 *
 * The hidden copy plays at 2x with pitch correction off. That audio is the
 * original sped up like a tape, so treating its samples as if they were taken
 * at half the rate gives back the original sound exactly; nothing is
 * time-stretched. Whisper hears normal speech, and the reader still gains a
 * second of film every second, building a lead of about half a minute.
 *
 * ## Timing
 *
 * Time is counted in samples from where the reader started, not read off the
 * hidden element, so a cue's start and end are film time to within a frame.
 */

export type FilmCue = {
  id: string
  /** Film time, seconds. */
  start: number
  end: number
  text: string
  /** Base language tag of the text, e.g. 'ta'. */
  lang: string
}

type Options = {
  src: string
  /** 'auto' or a tag such as 'ta' / 'ta-IN'. */
  lang: string
  onCue: (cue: FilmCue) => void
  onTrouble: (message: string) => void
}

const RATE = 2
const OUT_RATE = 16000
const FRAME = 320 // 20 ms at 16 kHz
/** Stop reading this far ahead of the picture; resume below LEAD_LOW. */
const LEAD_HIGH = 45
const LEAD_LOW = 30
/** Piece length bounds, seconds of film. */
const MIN_PIECE = 2
const MAX_PIECE = 10
/** A pause this long ends a piece. Whisper's timings split it into lines. */
const PAUSE = 0.45

const WHISPER: Record<string, string> = {
  en: 'english', ta: 'tamil', hi: 'hindi', te: 'telugu', ml: 'malayalam',
  kn: 'kannada', mr: 'marathi', bn: 'bengali', gu: 'gujarati',
}
const CODE: Record<string, string> = Object.fromEntries(Object.entries(WHISPER).map(([k, v]) => [v, k]))

export function filmReaderSupported(): boolean {
  return Boolean(window.bell?.speech) && typeof AudioContext !== 'undefined'
}

type Piece = { seq: number; start: number; end: number; pcm: Float32Array; gen: number }

export class FilmReader {
  private el: HTMLAudioElement
  private ctx: AudioContext | null = null
  private node: ScriptProcessorNode | null = null
  private offEvent: (() => void) | null = null
  private stopped = false

  /** Bumped on every reposition so audio from before it is thrown away. */
  private gen = 0
  /** Film time at the reader's current sample. */
  private pos = 0
  /** Where the current stretch of reading began. */
  private spanStart = 0
  /** Fractional resampler position, in input samples. */
  private frac = 0
  /** Picture time and state, from the host's visible player. */
  private watch = 0

  /** The piece being gathered. */
  private buf: number[] = []
  private bufStart = 0
  private quietFrames = 0
  private frameAcc: number[] = []
  private noiseFloor = 0.01

  private queue: Piece[] = []
  private inFlight: Piece | null = null
  private seq = 0
  /** Film ranges already read, merged, so a seek back is not read twice. */
  private covered: [number, number][] = []
  /** Shorter pieces when the language is detected, so a switch is not swallowed. */
  private get maxPiece() {
    return this.opts.lang === 'auto' ? 6 : MAX_PIECE
  }

  constructor(private opts: Options) {
    // An <audio> element plays a video file's sound without decoding pictures.
    this.el = document.createElement('audio')
    this.el.src = opts.src
    this.el.preload = 'auto'
    ;(this.el as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = false
  }

  async start(): Promise<void> {
    const bell = window.bell
    if (!bell?.speech) throw new Error('Film subtitles need the Zpot desktop app.')
    this.offEvent = bell.speech.on((e) => this.onEvent(e as SpeechEvent))
    const lang = this.opts.lang === 'auto' ? '' : WHISPER[this.opts.lang.split('-')[0]] ?? ''
    const ok = await bell.speech.open(lang, 'film')
    if (!ok) throw new Error('The speech model could not be opened.')

    this.ctx = new AudioContext()
    const source = this.ctx.createMediaElementSource(this.el)
    // ScriptProcessor rather than a worklet: no module to load from an asar,
    // and 4096 frames is plenty of slack for work this light.
    this.node = this.ctx.createScriptProcessor(4096, 2, 1)
    this.node.onaudioprocess = (ev) => this.onAudio(ev.inputBuffer)
    const mute = this.ctx.createGain()
    mute.gain.value = 0
    source.connect(this.node)
    this.node.connect(mute)
    mute.connect(this.ctx.destination)
    await this.ctx.resume()
  }

  /** Called often by the host's player: where the picture is now. */
  sync(time: number): void {
    if (this.stopped) return
    this.watch = time
    const within = (t: number) => t >= this.spanStart - 0.5 && t <= this.pos + 1
    if (!within(time)) {
      // The picture jumped somewhere the reader is not. Skip anything already
      // read there and start where that reading ends.
      const target = this.coveredEnd(time) ?? time
      if (!within(target)) return void this.moveTo(target)
    }
    this.pace()
  }

  stop(): void {
    this.stopped = true
    this.el.pause()
    this.el.removeAttribute('src')
    this.el.load()
    this.node?.disconnect()
    void this.ctx?.close()
    this.offEvent?.()
    window.bell?.speech.close()
  }

  /* ---------------- reading ---------------- */

  private moveTo(t: number) {
    this.gen++
    this.el.pause()
    this.queue = []
    this.buf = []
    this.frameAcc = []
    this.quietFrames = 0
    this.frac = 0
    this.pos = t
    this.spanStart = t
    this.bufStart = t
    this.el.currentTime = t
    this.el.playbackRate = RATE
    this.pace()
  }

  private pace() {
    const lead = this.pos - this.watch
    const backlog = this.queue.length + (this.inFlight ? 1 : 0)
    const ended = this.el.ended || (this.el.duration > 0 && this.pos >= this.el.duration - 0.05)
    if (ended) {
      if (!this.el.paused) this.el.pause()
      this.flush(true)
      return
    }
    if (this.el.paused) {
      if (lead < LEAD_LOW && backlog < 3) {
        this.el.playbackRate = RATE
        void this.el.play().catch(() => this.opts.onTrouble('The film could not be read for subtitles.'))
      }
    } else if (lead > LEAD_HIGH || backlog >= 4) {
      this.el.pause()
    }
  }

  private onAudio(input: AudioBuffer) {
    if (this.stopped || this.el.paused || this.el.seeking) return
    const n = input.length
    const a = input.getChannelData(0)
    const b = input.numberOfChannels > 1 ? input.getChannelData(1) : a
    // Samples of the original film per output sample.
    const step = input.sampleRate / RATE / OUT_RATE
    const lowpass = Math.max(1, Math.round(step))
    let i = this.frac
    for (; i < n; i += step) {
      const k = Math.floor(i)
      let sum = 0
      let cnt = 0
      for (let j = k - lowpass + 1; j <= k; j++) {
        if (j < 0) continue
        sum += a[j] + b[j]
        cnt++
      }
      this.pushSample(cnt ? sum / (2 * cnt) : 0)
    }
    this.frac = i - n
    this.pace()
  }

  private pushSample(v: number) {
    this.buf.push(v)
    this.frameAcc.push(v)
    this.pos += 1 / OUT_RATE
    if (this.frameAcc.length < FRAME) return
    let e = 0
    for (const x of this.frameAcc) e += x * x
    const rms = Math.sqrt(e / FRAME)
    this.frameAcc = []
    // A slow-moving floor, so "quiet" means quiet for *this* film.
    this.noiseFloor = rms < this.noiseFloor ? rms * 0.2 + this.noiseFloor * 0.8 : this.noiseFloor * 0.995 + rms * 0.005
    const quiet = rms < Math.max(0.006, this.noiseFloor * 1.8)
    this.quietFrames = quiet ? this.quietFrames + 1 : 0

    const len = this.buf.length / OUT_RATE
    // Do not gather leading silence.
    if (quiet && len <= PAUSE) {
      this.buf = []
      this.bufStart = this.pos
      return
    }
    if ((len >= MIN_PIECE && this.quietFrames * 0.02 >= PAUSE) || len >= this.maxPiece) this.flush(false)
  }

  private flush(atEnd: boolean) {
    const len = this.buf.length / OUT_RATE
    if (len < 0.4) {
      if (atEnd) this.buf = []
      return
    }
    let cut = this.buf.length
    if (len >= this.maxPiece && !atEnd) {
      // Mid-sentence: cut at the quietest 20 ms of the last two seconds.
      const from = Math.max(0, this.buf.length - 2 * OUT_RATE)
      let best = Infinity
      for (let s = from; s + FRAME <= this.buf.length; s += FRAME) {
        let e = 0
        for (let j = s; j < s + FRAME; j++) e += this.buf[j] * this.buf[j]
        if (e < best) {
          best = e
          cut = s + FRAME
        }
      }
    }
    const pcm = Float32Array.from(this.buf.slice(0, cut))
    const start = this.bufStart
    const end = start + pcm.length / OUT_RATE
    this.buf = this.buf.slice(cut)
    this.bufStart = end
    this.queue.push({ seq: ++this.seq, start, end, pcm, gen: this.gen })
    this.next()
  }

  /* ---------------- transcribing ---------------- */

  private next() {
    if (this.inFlight || this.stopped) return
    const piece = this.queue.shift()
    if (!piece) return
    this.inFlight = piece
    window.bell.speech.audio(piece.pcm, true, piece.seq)
  }

  private onEvent(e: SpeechEvent) {
    if (e.type === 'failed' && e.fatal) this.opts.onTrouble(e.reason ?? 'Speech recognition stopped.')
    if (e.type !== 'done') return
    const piece = this.inFlight
    if (!piece || piece.seq !== e.seq) return
    this.inFlight = null
    this.addCovered(piece.start, piece.end)
    if (e.text) {
      const lang = CODE[e.lang ?? ''] ?? (this.opts.lang === 'auto' ? 'en' : this.opts.lang.split('-')[0])
      const parts = e.parts?.length ? e.parts : [{ s: 0, e: piece.end - piece.start, text: e.text }]
      for (const p of parts) {
        const start = piece.start + Math.max(0, p.s)
        const end = Math.max(start + 0.5, Math.min(piece.end, piece.start + p.e))
        this.opts.onCue({ id: `fc-${Math.round(start * 1000)}`, start, end, text: p.text, lang })
      }
    }
    this.next()
    this.pace()
  }

  /* ---------------- covered ranges ---------------- */

  private addCovered(a: number, b: number) {
    const list = [...this.covered, [a, b] as [number, number]].sort((x, y) => x[0] - y[0])
    const out: [number, number][] = []
    for (const r of list) {
      const last = out[out.length - 1]
      if (last && r[0] <= last[1] + 0.05) last[1] = Math.max(last[1], r[1])
      else out.push([r[0], r[1]])
    }
    this.covered = out
  }

  /** If `t` was already read, where that reading ends. */
  private coveredEnd(t: number): number | null {
    for (const [a, b] of this.covered) if (t >= a && t < b) return b
    return null
  }
}

type SpeechEvent = {
  type: string
  seq?: number
  text?: string
  lang?: string
  reason?: string
  fatal?: boolean
  parts?: { s: number; e: number; text: string }[]
}
