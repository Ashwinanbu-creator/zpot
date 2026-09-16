/**
 * WorkspaceCompositor — turns the host's workspace into one outgoing video track.
 *
 * Why capture rather than mirror state: the workspace is a live browser the host
 * scrolls, clicks and types in, plus a PDF, plus the keyed camera laid over it.
 * Replaying URLs on every client would desync the moment the host interacts with
 * anything. So we capture the Bell window (Electron's display-media handler pins
 * getDisplayMedia to our own window — no picker), crop to the workspace
 * rectangle, and publish that single track. Every joinee then sees exactly what
 * the host sees, including the host standing in front of it.
 *
 * The crop is recomputed every frame from a live DOMRect, so resizing the window
 * or collapsing the chat panel needs no renegotiation.
 */

export type CompositorOptions = {
  /** Live rect of the workspace area, in CSS pixels. */
  getRect: () => DOMRect | null
  width?: number
  height?: number
  fps?: number
}

export class WorkspaceCompositor {
  private video = document.createElement('video')
  private canvas = document.createElement('canvas')
  private ctx: CanvasRenderingContext2D
  private source: MediaStream | null = null
  private output: MediaStream | null = null
  private raf = 0
  private rvfc = 0
  private usingRvfc = false
  private running = false
  private opts: Required<CompositorOptions>

  /** Set when the underlying capture ends (host revoked screen recording, etc). */
  onended: (() => void) | null = null

  constructor(options: CompositorOptions) {
    this.opts = {
      width: 1920,
      height: 1080,
      fps: 30,
      ...options,
    } as Required<CompositorOptions>

    this.canvas.width = this.opts.width
    this.canvas.height = this.opts.height

    const ctx = this.canvas.getContext('2d', { alpha: false, desynchronized: true })
    if (!ctx) throw new Error('2D canvas unavailable')
    this.ctx = ctx
    this.ctx.imageSmoothingEnabled = true
    this.ctx.imageSmoothingQuality = 'high'

    this.video.muted = true
    this.video.playsInline = true
  }

  async start(): Promise<MediaStreamTrack> {
    if (this.output) return this.output.getVideoTracks()[0]

    // Electron's setDisplayMediaRequestHandler resolves this to the Bell window.
    this.source = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: this.opts.fps },
      audio: false,
    })

    const sourceTrack = this.source.getVideoTracks()[0]
    sourceTrack.addEventListener('ended', () => {
      this.stop()
      this.onended?.()
    })

    this.video.srcObject = this.source
    await this.video.play()

    // Wait for real frame dimensions before the first draw.
    if (this.video.videoWidth === 0) {
      await new Promise<void>((resolve) => {
        const on = () => {
          this.video.removeEventListener('loadedmetadata', on)
          resolve()
        }
        this.video.addEventListener('loadedmetadata', on)
      })
    }

    this.output = this.canvas.captureStream(this.opts.fps)
    const track = this.output.getVideoTracks()[0]
    // Tells the encoder to favour sharp text over smooth motion — the workspace
    // is mostly a web page, and blurry 10pt type is what makes shared screens
    // useless.
    track.contentHint = 'detail'

    this.running = true

    // Drive drawing off actual video frames rather than the display refresh.
    //
    // requestAnimationFrame fires at ~60Hz while the capture produces ~30 new
    // frames a second, so half the draws re-encode a frame nobody has changed —
    // wasted CPU on the machine that is also running the meeting — and a frame
    // can sit up to a refresh interval before it is drawn.
    // requestVideoFrameCallback fires exactly when a new frame arrives, so the
    // path from "the host scrolled" to "it is on the wire" is as short as the
    // browser allows.
    if (typeof this.video.requestVideoFrameCallback === 'function') {
      this.usingRvfc = true
      this.rvfc = this.video.requestVideoFrameCallback(this.onFrame)
    } else {
      this.raf = requestAnimationFrame(this.onFrame)
    }

    return track
  }

  private onFrame = () => {
    if (!this.running) return

    // Queue the next callback first, so a slow draw cannot stall the chain.
    if (this.usingRvfc) {
      this.rvfc = this.video.requestVideoFrameCallback(this.onFrame)
    } else {
      this.raf = requestAnimationFrame(this.onFrame)
    }

    const { video, ctx, canvas } = this
    if (video.readyState < 2 || video.videoWidth === 0) return

    const rect = this.opts.getRect()
    if (!rect || rect.width < 2 || rect.height < 2) return

    // The captured frame is the whole Bell window at device pixel scale; map CSS
    // pixels onto it. Separate X/Y scales absorb any chrome the capture includes.
    const scaleX = video.videoWidth / window.innerWidth
    const scaleY = video.videoHeight / window.innerHeight

    const sx = Math.max(0, Math.round(rect.left * scaleX))
    const sy = Math.max(0, Math.round(rect.top * scaleY))
    const sw = Math.min(video.videoWidth - sx, Math.round(rect.width * scaleX))
    const sh = Math.min(video.videoHeight - sy, Math.round(rect.height * scaleY))
    if (sw <= 0 || sh <= 0) return

    // Letterbox rather than stretch, so a tall workspace never distorts faces.
    const srcAspect = sw / sh
    const dstAspect = canvas.width / canvas.height
    let dw = canvas.width
    let dh = canvas.height
    if (srcAspect > dstAspect) {
      dh = Math.round(canvas.width / srcAspect)
    } else {
      dw = Math.round(canvas.height * srcAspect)
    }
    const dx = Math.round((canvas.width - dw) / 2)
    const dy = Math.round((canvas.height - dh) / 2)

    ctx.fillStyle = '#0F1218'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh)
  }

  stop() {
    this.running = false
    cancelAnimationFrame(this.raf)
    if (this.usingRvfc && this.rvfc) this.video.cancelVideoFrameCallback?.(this.rvfc)
    this.source?.getTracks().forEach((t) => t.stop())
    this.output?.getTracks().forEach((t) => t.stop())
    this.source = null
    this.output = null
    this.video.srcObject = null
  }
}
