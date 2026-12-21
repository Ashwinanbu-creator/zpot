import { AudioMixer } from './audioMix'
import { containerOf, recordingSupported } from './recorder'

/**
 * The rolling buffer behind "save the last few minutes".
 *
 * A class is full of moments you only realise were worth keeping once they are
 * over: the one explanation that finally landed, the question that turned out
 * to matter. Pressing Record afterwards is too late, and recording the whole
 * two hours to keep ninety seconds is a waste of the host's disk and CPU. So
 * this keeps the recent past in memory and writes a file out of it on demand.
 *
 * ## Why the first chunk is kept for ever
 *
 * MediaRecorder's first chunk is the initialisation segment — for MP4 the
 * `ftyp` and `moov` boxes, for WebM the EBML header and segment info. Every
 * chunk after it is a self-contained fragment. Keep the header and any run of
 * later fragments and the result is playable; drop the header and no player
 * can make sense of a single byte. So the header sits outside the ring buffer
 * and the fragments rotate through it.
 *
 * One honest caveat: the fragments carry their original timestamps, so a clip
 * saved forty minutes into a class begins at forty minutes on its own
 * timeline. QuickTime and VLC handle that; some players show the duration
 * oddly. Remuxing to fix it would mean shipping an MP4 muxer, which is a great
 * deal of machinery for a cosmetic problem.
 */

/** How often a fragment is cut. Also the granularity of "the last N minutes". */
const CHUNK_MS = 1000

/**
 * The longest window anybody can ask for, and therefore how much is kept.
 *
 * Cmd+9 is the deepest hotkey, so nine minutes is the whole requirement. A
 * minute of slack absorbs the fragment that straddles the boundary.
 */
export const MAX_CLIP_MINUTES = 9
const KEEP_MS = (MAX_CLIP_MINUTES + 1) * 60_000

/**
 * A hard ceiling on what the buffer may hold, whatever the bitrate does.
 *
 * At the bitrate below, ten minutes is about 190 MB. This stops a
 * misconfiguration or a pathological scene turning the host's meeting into a
 * swap storm — the buffer drops its oldest fragments to stay under it, which
 * costs depth rather than the class.
 */
const MAX_BYTES = 320 * 1024 * 1024

/**
 * Lower than the full recording's 4 Mbps, deliberately.
 *
 * This encode runs for the whole lesson alongside the WebRTC encode and the
 * canvas composite, so it is the one that has to be cheap. 2.5 Mbps at 1080p
 * still reads text on replay, and it halves what sits in memory.
 */
const CLIP_BITRATE = 2_500_000

type Fragment = { at: number; blob: Blob }

export type PreRecorderOptions = {
  /** The compositor's second capture. Owned by the caller, not stopped here. */
  video: MediaStreamTrack
  fps: number
  onError: (message: string) => void
}

export class PreRecorder {
  private opts: PreRecorderOptions
  private mixer = new AudioMixer()
  private recorder: MediaRecorder | null = null
  private mimeType = ''
  /** The initialisation segment. Never dropped while the buffer is running. */
  private header: Blob | null = null
  private fragments: Fragment[] = []
  private bytes = 0

  constructor(options: PreRecorderOptions) {
    this.opts = options
  }

  get running(): boolean {
    return this.recorder !== null
  }

  /** How much past footage is available right now, in whole seconds. */
  get bufferedMs(): number {
    const oldest = this.fragments[0]
    return oldest ? Math.max(0, Date.now() - oldest.at) : 0
  }

  static supported(): boolean {
    return recordingSupported()
  }

  async start(audioTracks: MediaStreamTrack[]): Promise<void> {
    if (this.recorder) return
    const mimeType = pickClipMime()
    if (!mimeType) throw new Error('This build cannot record video.')
    this.mimeType = mimeType

    await this.mixer.resume()
    this.mixer.sync(audioTracks)

    const stream = new MediaStream([this.opts.video, ...this.mixer.tracks()])
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: CLIP_BITRATE,
      audioBitsPerSecond: 128_000,
    })

    recorder.ondataavailable = (event) => {
      if (!event.data || event.data.size === 0) return
      // The first blob is the header and is kept out of the rotation.
      if (!this.header) {
        this.header = event.data
        return
      }
      this.fragments.push({ at: Date.now(), blob: event.data })
      this.bytes += event.data.size
      this.trim()
    }
    recorder.onerror = () => {
      this.opts.onError('The precorder stopped. Turn it on again to keep recent footage.')
      this.stop()
    }

    recorder.start(CHUNK_MS)
    this.recorder = recorder
  }

  /** Keep the mix in step with who is in the room. */
  syncAudio(tracks: MediaStreamTrack[]): void {
    if (!this.recorder) return
    this.mixer.sync(tracks)
  }

  private trim() {
    const cutoff = Date.now() - KEEP_MS
    while (this.fragments.length > 0) {
      const oldest = this.fragments[0]
      const tooOld = oldest.at < cutoff
      const tooBig = this.bytes > MAX_BYTES
      if (!tooOld && !tooBig) break
      this.fragments.shift()
      this.bytes -= oldest.blob.size
    }
  }

  /**
   * Write the last `minutes` of footage to a file and return where it went.
   *
   * Returns null when there is nothing buffered yet — pressing the hotkey two
   * seconds after arming it is a reasonable thing to do by accident.
   */
  async saveLast(
    minutes: number,
    meta: { className: string; code: string },
  ): Promise<{ path: string; seconds: number } | null> {
    if (!this.recorder || !this.header) return null

    /**
     * Flush first.
     *
     * Up to a second of the most interesting footage — the part that just
     * happened, which is why the hotkey was pressed — is still inside the
     * encoder. `requestData` cuts a fragment now so it lands in the buffer
     * before the window below is measured.
     */
    try {
      this.recorder.requestData()
      await new Promise((resolve) => setTimeout(resolve, 60))
    } catch {
      /* not fatal: the clip is a fragment shorter */
    }

    const cutoff = Date.now() - minutes * 60_000
    const wanted = this.fragments.filter((f) => f.at >= cutoff)
    if (wanted.length === 0) return null

    const container = containerOf(this.mimeType)
    const target = await window.bell.recording.clipStart({ ...meta, container })
    try {
      // The header, then the fragments in order. Anything else is unplayable.
      const parts = [this.header, ...wanted.map((f) => f.blob)]
      for (const part of parts) {
        const buffer = await part.arrayBuffer()
        const ok = await window.bell.recording.clipWrite(new Uint8Array(buffer))
        if (!ok) throw new Error('The clip could not be written.')
      }
    } catch (err) {
      await window.bell.recording.clipCancel().catch(() => undefined)
      throw err
    }

    const result = await window.bell.recording.clipStop()
    const seconds = Math.round((Date.now() - wanted[0].at) / 1000)
    return result ? { path: result.path, seconds } : null
  }

  stop(): void {
    const recorder = this.recorder
    this.recorder = null
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        /* already stopped */
      }
    }
    this.header = null
    this.fragments = []
    this.bytes = 0
    this.mixer.close()
  }
}

/**
 * MP4 first, same as the full recording — a saved clip is a video somebody will
 * try to open in QuickTime or drop into a slide deck.
 */
function pickClipMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ]
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? null
}
