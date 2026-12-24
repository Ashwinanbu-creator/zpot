/**
 * ClassRecorder — writes the class to the host's own disk.
 *
 * **What gets recorded.** The video comes from the compositor's canvas, which
 * is already cropped to the workspace rectangle: the Google page or the PDF,
 * with the keyed host drawn over it. So the recording is exactly what the class
 * saw and nothing else — no tab bar, no address field, no chat, no register of
 * names and email addresses. That is not a filter applied afterwards; those
 * pixels never enter the canvas in the first place, which is the only way to be
 * sure of it.
 *
 * **Where it goes.** Chunks are handed to the main process every few seconds
 * and appended to a file as they arrive. An hour of class is several gigabytes,
 * and the obvious implementation — collect blobs, concatenate at the end —
 * would hold all of it in the renderer that is simultaneously running the
 * meeting. A long class would end by killing the tab it was recording.
 *
 * **Audio.** Everyone's voice, mixed through WebAudio into one track: the
 * host's microphone plus every remote participant's audio. Tracks come and go
 * as people are promoted and leave, so the graph is edited live rather than
 * built once.
 */

import { AudioMixer } from './audioMix'
import type { RecordingResult, RecordingTarget } from '../types'

export type ClassRecorderOptions = {
  /** The composited workspace, as a track of its own. */
  video: MediaStreamTrack
  /**
   * Whether stopping the recording should also stop this track.
   *
   * True when the caller made the track *for* the recorder — a second capture
   * off the compositor's canvas, which nothing else will ever close. False when
   * it is a track the class is watching: the browser host passes the live screen
   * share, and stopping that would end the broadcast to save a file.
   */
  ownsVideo: boolean
  fps: number
  /** Reported to the host and then the recorder stops; never silent. */
  onError: (message: string) => void
}

/**
 * MP4 first, WebM as the fallback.
 *
 * MP4 is what a recorded lesson should be: it opens in QuickTime, in Keynote,
 * on a phone, and in whatever the school uses to play videos, none of which is
 * reliably true of WebM on a Mac. Chromium muxes fragmented MP4, so appending
 * chunks to a file as they arrive works exactly as it does for WebM.
 *
 * H.264 also has hardware encoding on every Mac Zpot runs on, which matters
 * here more than usual: the host's machine is already compositing a canvas
 * every frame and running a WebRTC encode for the whole class, so a software
 * VP9 encode on top is the wrong thing to spend that CPU on. VP8 stays ahead of
 * VP9 in the fallback list for the same reason.
 *
 * Nothing here assumes MP4 is available — the list is probed at runtime and the
 * file is named after whichever container was actually accepted, so a build
 * without an MP4 muxer writes a correct .webm rather than a mislabelled file.
 */
const MIME_PREFERENCES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
]

function pickMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null
  return MIME_PREFERENCES.find((type) => MediaRecorder.isTypeSupported(type)) ?? null
}

/** `mp4` or `webm`, from whatever the recorder agreed to produce. */
export function containerOf(mimeType: string): 'mp4' | 'webm' {
  return mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'
}

export function recordingSupported(): boolean {
  return pickMimeType() !== null
}

/**
 * How often a chunk is handed over.
 *
 * Long enough that IPC is not a per-frame cost, short enough that a crash loses
 * seconds rather than the lesson.
 */
const CHUNK_MS = 3000

/** Generous for a screen recording at 1080p; text stays legible on replay. */
const DEFAULT_BITRATE = 4_000_000

export type RecorderState = 'idle' | 'recording' | 'paused'

export class ClassRecorder {
  private opts: ClassRecorderOptions
  /** Shared with the pre-recorder; see AudioMixer for the two decisions in it. */
  private mixer = new AudioMixer()
  private recorder: MediaRecorder | null = null
  private target: RecordingTarget | null = null

  private startedAt = 0
  private pausedAt = 0
  private pausedTotal = 0

  /**
   * Chunks must reach the file in the order they were produced, and turning a
   * Blob into bytes is asynchronous — two chunks in flight at once can land
   * swapped, which corrupts the container. Every write is appended to this
   * chain instead.
   */
  private writeChain: Promise<void> = Promise.resolve()
  private failed = false

  state: RecorderState = 'idle'

  constructor(options: ClassRecorderOptions) {
    this.opts = options
  }

  /** Recording time so far, with paused stretches excluded. */
  get elapsedMs(): number {
    return this.offsetFor(Date.now())
  }

  /**
   * Where a wall-clock moment falls inside the recording.
   *
   * Subtitles need this rather than raw timestamps: a ten-minute break would
   * otherwise push every caption after it ten minutes late for the rest of the
   * file. Anything spoken *during* a pause collapses onto the moment the pause
   * began, which is the only honest answer — that time does not exist in the
   * recording.
   */
  offsetFor(at: number): number {
    if (this.state === 'idle') return 0
    const frozen = this.state === 'paused' ? Math.max(0, at - this.pausedAt) : 0
    return Math.max(0, at - this.startedAt - this.pausedTotal - frozen)
  }

  /* ---------------- audio ---------------- */

  /**
   * Make the mix match the room: add whoever is new, unhook whoever has gone.
   *
   * Callers hand over the whole current set rather than diffing it themselves,
   * because they get told *that* the room changed, not how. Without the removal
   * half, every participant who speaks and then leaves strands a source node
   * wired to a dead track for the rest of the recording.
   */
  syncAudio(tracks: MediaStreamTrack[]) {
    if (this.state === 'idle') return
    this.mixer.sync(tracks)
  }

  /* ---------------- lifecycle ---------------- */

  async start(
    meta: { className: string; code: string; kind?: 'meeting' | 'class' },
    audioTracks: MediaStreamTrack[],
  ): Promise<RecordingTarget> {
    if (this.state !== 'idle') throw new Error('Already recording.')

    const mimeType = pickMimeType()
    if (!mimeType) throw new Error('This build cannot record video.')

    // Open the file before touching the media graph: if the disk refuses, the
    // host gets a plain failure instead of a recorder running with nowhere to
    // put its output. The extension follows the container the recorder just
    // agreed to, so the name never lies about the bytes.
    const target = await window.bell.recording.start({
      ...meta,
      container: containerOf(mimeType),
    })

    await this.mixer.resume()

    this.state = 'recording'
    this.mixer.sync(audioTracks)

    const stream = new MediaStream([this.opts.video, ...this.mixer.tracks()])

    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: DEFAULT_BITRATE,
    })

    recorder.ondataavailable = (event) => {
      if (!event.data || event.data.size === 0 || this.failed) return
      const blob = event.data
      this.writeChain = this.writeChain.then(async () => {
        if (this.failed) return
        const buffer = await blob.arrayBuffer()
        const ok = await window.bell.recording.write(new Uint8Array(buffer))
        if (!ok && !this.failed) {
          this.failed = true
          this.opts.onError(
            'The recording could not be written to disk and has stopped. The part already ' +
              'saved is intact.',
          )
          try {
            recorder.stop()
          } catch {
            /* already stopping */
          }
        }
      })
    }

    recorder.onerror = () => {
      if (this.failed) return
      this.failed = true
      this.opts.onError('The recorder stopped unexpectedly. The part already saved is intact.')
    }

    this.recorder = recorder
    this.target = target
    this.startedAt = Date.now()
    this.pausedTotal = 0
    this.pausedAt = 0
    this.failed = false

    recorder.start(CHUNK_MS)
    return target
  }

  pause() {
    if (this.state !== 'recording' || !this.recorder) return
    this.state = 'paused'
    this.pausedAt = Date.now()
    try {
      this.recorder.pause()
    } catch {
      /* already paused */
    }
  }

  resume() {
    if (this.state !== 'paused' || !this.recorder) return
    this.pausedTotal += Date.now() - this.pausedAt
    this.pausedAt = 0
    this.state = 'recording'
    try {
      this.recorder.resume()
    } catch {
      /* already running */
    }
  }

  /**
   * Finish and close the file.
   *
   * The wait for `onstop` is what makes the last few seconds survive: stopping a
   * MediaRecorder flushes one final chunk asynchronously, and closing the file
   * before it arrives truncates the end of the class.
   */
  async stop(vtt: string | null): Promise<RecordingResult | null> {
    const recorder = this.recorder
    if (!recorder || this.state === 'idle') return null

    this.state = 'idle'
    this.recorder = null

    if (recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve()
        try {
          recorder.stop()
        } catch {
          resolve()
        }
      })
    }

    await this.writeChain.catch(() => undefined)
    this.teardownMedia()

    const result = await window.bell.recording.stop({ vtt })
    this.target = null
    return result
  }

  /** Give up and delete the partial file. Used when a start goes wrong. */
  async cancel() {
    const recorder = this.recorder
    this.recorder = null
    this.state = 'idle'
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        /* already stopped */
      }
    }
    await this.writeChain.catch(() => undefined)
    this.teardownMedia()
    await window.bell.recording.cancel().catch(() => undefined)
    this.target = null
  }

  private teardownMedia() {
    if (this.opts.ownsVideo) this.opts.video.stop()
    this.mixer.close()
  }
}
