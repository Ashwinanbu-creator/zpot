/**
 * WorkspaceCompositor — turns the host's workspace into one outgoing video track.
 *
 * Why capture rather than mirror state: the workspace is a live browser the host
 * scrolls, clicks and types in, plus a PDF, plus the keyed camera laid over it.
 * Replaying URLs on every client would desync the moment the host interacts with
 * anything. So we capture the Zpot window (Electron's display-media handler pins
 * getDisplayMedia to our own window — no picker), crop to the workspace
 * rectangle, and publish that single track. Every joinee then sees exactly what
 * the host sees, including the host standing in front of it.
 *
 * The crop is recomputed every frame from a live DOMRect, so resizing the window
 * or collapsing the chat panel needs no renegotiation.
 */

export type CompositorOptions = {
  /**
   * Live rect of the workspace area, in CSS pixels, within a capture of the
   * whole Zpot window.
   *
   * Omitted in the browser build. There the source track is *already* exactly
   * the region to publish — Element Capture confines it to the workspace
   * element, or the host picked a tab — so there is nothing to crop and no
   * window to measure against.
   */
  getRect?: () => DOMRect | null
  /**
   * A capture that has already been acquired, used instead of asking for one.
   *
   * Electron resolves getDisplayMedia to Zpot's own window with no picker. A
   * browser cannot do that: the host has already been through the picker by the
   * time we get here, and calling it again would put a second dialog in front
   * of them and hand back a different surface.
   */
  source?: MediaStream
  /**
   * An optional camera layer drawn after the workspace has been cropped.
   * This lets the host hide their local preview without removing their camera
   * from the picture that participants receive.
   */
  getCameraOverlay?: () => CameraOverlay | CanvasImageSource | null
  width?: number
  height?: number
  fps?: number
}

/** What the class sees while the host is on a break. */
type PausedCard = { title: string; detail: string }

/**
 * The host's camera, placed where it sits on the host's own screen.
 * `rect` is in CSS pixels, in the same space as `getRect()`.
 */
export type CameraOverlay = { source: CanvasImageSource; rect: DOMRect; label?: string; radius?: number }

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
  private opts: CompositorOptions & { width: number; height: number; fps: number }
  /**
   * While set, the workspace is not drawn at all and this card is drawn instead.
   *
   * Replacing the picture here — inside the compositor, before the encode — is
   * what makes "pause the class" mean something. Muting the track or dropping
   * the publication would leave the class staring at a frozen last frame of
   * whatever the host happened to have on screen, and unpublishing would force a
   * renegotiation on a thousand clients just to take a break. Drawing a card
   * keeps one steady track running and guarantees nothing from the host's screen
   * goes out while they are away.
   */
  private paused: PausedCard | null = null

  /** Set when the underlying capture ends (host revoked screen recording, etc). */
  onended: (() => void) | null = null

  constructor(options: CompositorOptions) {
    this.opts = {
      width: 1920,
      height: 1080,
      fps: 30,
      ...options,
    }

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

    // Electron's setDisplayMediaRequestHandler resolves this to the Zpot window.
    // `max`, not `ideal`: a ceiling that stops Chromium force-fitting a large
    // display down before we have cropped anything, without pinning the source
    // to whatever size the window happened to be when the class started.
    //
    // `audio: true` asks for the sound of what is being shared. What arrives
    // depends on the platform — the whole machine's output on Windows, the
    // workspace frame's own audio on macOS — and it may be nothing at all, so
    // every consumer treats it as optional. See the handler in electron/main.ts.
    this.source =
      this.opts.source ??
      (await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: this.opts.fps,
          width: { max: 3840 },
          height: { max: 2160 },
        },
        audio: true,
      }))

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

    this.fitCanvasToSource()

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

    // Before the readyState guard on purpose: the break card must appear even
    // if the underlying capture is stalling, which is exactly when a host is
    // most likely to be stepping away from it.
    if (this.paused) return this.drawPaused()

    if (video.readyState < 2 || video.videoWidth === 0) return

    // A host who swaps a tab for their whole screen changes the source's shape
    // mid-class; without this the new picture would be letterboxed into the old
    // one's proportions for the rest of the lesson.
    this.fitCanvasToSource()

    let sx = 0
    let sy = 0
    let sw = video.videoWidth
    let sh = video.videoHeight

    if (this.opts.getRect) {
      const rect = this.opts.getRect()
      if (!rect || rect.width < 2 || rect.height < 2) return

      // The captured frame is the whole Zpot window at device pixel scale; map
      // CSS pixels onto it. Separate X/Y scales absorb any chrome the capture
      // includes.
      const scaleX = video.videoWidth / window.innerWidth
      const scaleY = video.videoHeight / window.innerHeight

      sx = Math.max(0, Math.round(rect.left * scaleX))
      sy = Math.max(0, Math.round(rect.top * scaleY))
      sw = Math.min(video.videoWidth - sx, Math.round(rect.width * scaleX))
      sh = Math.min(video.videoHeight - sy, Math.round(rect.height * scaleY))
    }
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

    // Usually the camera is already visible in the captured workspace. When
    // the host chooses "Hide me", CSS removes only that local preview and this
    // layer keeps the participant-facing composition exactly as it was.
    const camera = this.opts.getCameraOverlay?.()
    if (camera && 'source' in camera) {
      // Same place and size as on the host's screen: map the camera's CSS box
      // through the crop (sx..sw) and the letterbox (dx..dw).
      const region = this.opts.getRect?.()
      const r = camera.rect
      if (region && r.width > 2 && r.height > 2) {
        const k = dw / region.width
        const x = dx + (r.left - region.left) * k
        const y = dy + (r.top - region.top) * k
        const w = r.width * k
        const h = r.height * k
        ctx.save()
        ctx.beginPath()
        const rad = (camera.radius ?? 12) * k
        ctx.roundRect(x, y, w, h, rad)
        ctx.clip()
        ctx.drawImage(camera.source, x, y, w, h)
        ctx.restore()
        if (camera.label) {
          const fs = Math.max(10, Math.round(12 * k))
          ctx.font = `600 ${fs}px -apple-system, "Segoe UI", sans-serif`
          const tw = ctx.measureText(camera.label).width
          const px = 10 * k
          const lh = fs + 10 * k
          const lx = x + 10 * k
          const ly = y + h - lh - 10 * k
          ctx.fillStyle = 'rgba(12, 14, 20, 0.72)'
          ctx.beginPath()
          ctx.roundRect(lx, ly, tw + px * 2, lh, lh / 2)
          ctx.fill()
          ctx.fillStyle = '#fff'
          ctx.textBaseline = 'middle'
          ctx.fillText(camera.label, lx + px, ly + lh / 2)
        }
      }
    } else if (camera) {
      const margin = Math.round(canvas.width * 0.013)
      const cameraWidth = Math.round(canvas.width * 0.25)
      const cameraHeight = Math.round(cameraWidth * 9 / 16)
      ctx.drawImage(
        camera,
        canvas.width - cameraWidth - margin,
        canvas.height - cameraHeight - margin,
        cameraWidth,
        cameraHeight,
      )
    }
  }

  /**
   * Shape the canvas like the thing being captured.
   *
   * The canvas used to be a fixed 1920x1080 and the source was letterboxed into
   * it. That put grey bars in the *published picture*, and every viewer's player
   * then letterboxed that 16:9 frame again to fit their own stage — so a
   * participant watching a 16:10 screen share saw two sets of bars and a
   * workspace noticeably smaller than the space available for it.
   *
   * Matching the source's aspect means the compositor draws edge to edge and
   * pads nothing. One letterbox remains, in the viewer's player, which is
   * unavoidable and correct: it is the only one that knows the shape of the
   * window it has to fill.
   *
   * Bounded by the configured size so a 6K display does not become a 6K encode,
   * and rounded to even numbers because H.264 chroma subsampling wants them.
   */
  private fitCanvasToSource() {
    /**
     * The shape to match is what gets DRAWN, not what gets captured.
     *
     * On the desktop the capture is the whole Zpot window and only the
     * workspace rectangle is drawn from it, so matching the window's aspect
     * left the canvas the wrong shape and the letterbox exactly where it was.
     * In the browser there is no crop — the capture is already the region — so
     * the source's own dimensions are the right answer there.
     */
    const rect = this.opts.getRect?.()
    const useRect = Boolean(this.opts.getRect) && !!rect && rect.width >= 2 && rect.height >= 2
    const sw = useRect ? rect!.width : this.video.videoWidth
    const sh = useRect ? rect!.height : this.video.videoHeight
    if (sw < 2 || sh < 2) return

    const maxW = this.opts.width
    const maxH = this.opts.height
    // A rect is in CSS pixels; the capture may be denser. Scale up to the real
    // captured resolution so a Retina workspace is not published soft, but
    // never past the configured ceiling.
    const density = useRect && this.video.videoWidth > 0
      ? this.video.videoWidth / Math.max(1, window.innerWidth)
      : 1
    const targetW = sw * density
    const targetH = sh * density
    const scale = Math.min(maxW / targetW, maxH / targetH, 1)
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
    const width = even(targetW * scale)
    const height = even(targetH * scale)
    if (this.canvas.width === width && this.canvas.height === height) return

    // Before captureStream on the first call, so the track starts at the right
    // size rather than renegotiating a resolution one frame in.
    this.canvas.width = width
    this.canvas.height = height
  }

  /**
   * Put the class on a break, or take it off one.
   *
   * Takes effect on the next frame, with no renegotiation — the track carries
   * on exactly as before, it just carries a different picture.
   */
  setPaused(card: PausedCard | null) {
    this.paused = card
  }

  private drawPaused() {
    const { ctx, canvas } = this
    const card = this.paused
    if (!card) return
    const { width, height } = canvas

    ctx.fillStyle = '#151922'
    ctx.fillRect(0, 0, width, height)

    // A slow pulse, so a viewer can tell a paused class from a frozen stream
    // without having to wait and wonder. Driven by the clock rather than a
    // frame counter, so it looks the same whatever rate the capture is running.
    const pulse = 0.55 + 0.45 * Math.sin(Date.now() / 900)
    const radius = height * 0.085
    const cx = width / 2
    const cy = height * 0.37

    ctx.save()
    ctx.globalAlpha = 0.25 * pulse
    ctx.fillStyle = '#2e90d0'
    ctx.beginPath()
    ctx.arc(cx, cy, radius * 1.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()

    ctx.fillStyle = '#1d222d'
    ctx.beginPath()
    ctx.arc(cx, cy, radius, 0, Math.PI * 2)
    ctx.fill()

    // The universal pause glyph: two bars.
    const barW = radius * 0.22
    const barH = radius * 0.72
    ctx.fillStyle = '#2e90d0'
    ctx.fillRect(cx - barW * 1.6, cy - barH / 2, barW, barH)
    ctx.fillRect(cx + barW * 0.6, cy - barH / 2, barW, barH)

    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    ctx.fillStyle = '#eef0f4'
    ctx.font = `600 ${Math.round(height * 0.072)}px -apple-system, "Segoe UI", system-ui, sans-serif`
    ctx.fillText(card.title, cx, height * 0.58)

    ctx.fillStyle = '#8e97a9'
    ctx.font = `400 ${Math.round(height * 0.034)}px -apple-system, "Segoe UI", system-ui, sans-serif`
    ctx.fillText(card.detail, cx, height * 0.67)
  }

  /**
   * A second live track off the same canvas, for the recorder.
   *
   * Taking another `captureStream` rather than cloning the published track
   * keeps the two independent: the recorder can be paused, stopped and
   * restarted without touching what the class is watching, and stopping the
   * recording cannot end the broadcast. The drawing work is shared — one canvas
   * feeds both — so recording costs an encode, not a second composite.
   */
  /**
   * The audio that came with the capture, if any.
   *
   * Empty when the platform gave none — macOS with no workspace frame yet, or
   * a host who is sharing something silent. Callers mix it in when it is there
   * and carry on when it is not; a missing system-audio track is not a reason
   * to refuse to record.
   */
  systemAudioTracks(): MediaStreamTrack[] {
    return this.source?.getAudioTracks() ?? []
  }

  captureForRecording(fps = this.opts.fps): MediaStreamTrack {
    const stream = this.canvas.captureStream(fps)
    const track = stream.getVideoTracks()[0]
    track.contentHint = 'detail'
    return track
  }

  stop() {
    this.running = false
    this.paused = null
    cancelAnimationFrame(this.raf)
    if (this.usingRvfc && this.rvfc) this.video.cancelVideoFrameCallback?.(this.rvfc)
    this.source?.getTracks().forEach((t) => t.stop())
    this.output?.getTracks().forEach((t) => t.stop())
    this.source = null
    this.output = null
    this.video.srcObject = null
  }
}
