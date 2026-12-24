/**
 * MeetingCanvas — turns the meeting on screen into one video track.
 *
 * A class has a compositor (the workspace canvas) to record. A meeting has
 * none: it is a grid of separate <video> elements. This draws what the call
 * stage is showing — every tile, the shared screen, names, and initials for
 * cameras that are off — into a 1280×720 canvas, and hands back a track the
 * recorder and the precorder can use exactly as they use the compositor's.
 *
 * It reads the DOM rather than the tracks so the recording matches the layout
 * the person chose (grid, speaker, pinned, screen share) without duplicating
 * any of that logic here.
 */

const W = 1280
const H = 720

export type MeetingCanvasOptions = {
  /** The element that holds the call (`.call-stage`). */
  stage: () => HTMLElement | null
  /** Your own screen share: the stage shows a placeholder, the file should not. */
  localScreen: () => MediaStream | null
  fps: number
}

export class MeetingCanvas {
  private canvas = document.createElement('canvas')
  private ctx: CanvasRenderingContext2D
  private timer = 0
  private screenVideo: HTMLVideoElement | null = null
  private screenStream: MediaStream | null = null
  private users = 0

  constructor(private opts: MeetingCanvasOptions) {
    this.canvas.width = W
    this.canvas.height = H
    this.ctx = this.canvas.getContext('2d', { alpha: false })!
  }

  /** A new capture each time; the caller stops it. Drawing runs while any is live. */
  capture(): MediaStreamTrack {
    if (!this.timer) {
      this.draw()
      // setInterval, not requestAnimationFrame: rAF stops when the window is
      // hidden, and a meeting recorded while minimised should not freeze.
      this.timer = window.setInterval(() => this.draw(), Math.round(1000 / this.opts.fps))
    }
    this.users++
    const track = this.canvas.captureStream(this.opts.fps).getVideoTracks()[0]
    track.addEventListener('ended', () => this.release())
    const stop = track.stop.bind(track)
    track.stop = () => {
      if (track.readyState !== 'ended') {
        stop()
        this.release()
      }
    }
    return track
  }

  private release() {
    this.users = Math.max(0, this.users - 1)
    if (this.users === 0) this.stop()
  }

  stop() {
    window.clearInterval(this.timer)
    this.timer = 0
    this.users = 0
    if (this.screenVideo) {
      this.screenVideo.srcObject = null
      this.screenVideo = null
      this.screenStream = null
    }
  }

  private ownScreen(): HTMLVideoElement | null {
    const stream = this.opts.localScreen()
    if (!stream) {
      if (this.screenVideo) this.screenVideo.srcObject = null
      this.screenVideo = null
      this.screenStream = null
      return null
    }
    if (this.screenStream !== stream || !this.screenVideo) {
      const v = document.createElement('video')
      v.muted = true
      v.playsInline = true
      v.srcObject = stream
      void v.play().catch(() => undefined)
      this.screenVideo = v
      this.screenStream = stream
    }
    return this.screenVideo
  }

  private draw() {
    const ctx = this.ctx
    ctx.fillStyle = '#0e0f13'
    ctx.fillRect(0, 0, W, H)
    const stage = this.opts.stage()
    if (!stage) return
    // Frame the tiles themselves, not the whole stage: the stage keeps room
    // for the title and the call bar, which would only shrink the people.
    const stageBox = stage.getBoundingClientRect()
    if (stageBox.width < 2 || stageBox.height < 2) return
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity
    stage.querySelectorAll<HTMLElement>('.call-tile, .call-share-main').forEach((el) => {
      const q = el.getBoundingClientRect()
      if (q.width < 2 || q.height < 2) return
      l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom)
    })
    const pad = 12
    const box = l < r && t < b
      ? new DOMRect(l - pad, t - pad, r - l + pad * 2, b - t + pad * 2)
      : stageBox

    // Fit the stage into 16:9, letterboxed, keeping its proportions.
    const scale = Math.min(W / box.width, H / box.height)
    const ox = (W - box.width * scale) / 2
    const oy = (H - box.height * scale) / 2
    const map = (r: DOMRect) => ({
      x: ox + (r.left - box.left) * scale,
      y: oy + (r.top - box.top) * scale,
      w: r.width * scale,
      h: r.height * scale,
    })

    // The shared screen first, so tiles in the strip draw over nothing.
    const shareMain = stage.querySelector<HTMLElement>('.call-share-main')
    if (shareMain) {
      const r = map(shareMain.getBoundingClientRect())
      const own = this.ownScreen()
      const v = own ?? shareMain.querySelector('video')
      if (v) drawVideo(ctx, v, r, 'contain')
    } else {
      this.ownScreen()
    }

    stage.querySelectorAll<HTMLElement>('.call-tile').forEach((tile) => {
      const rect = tile.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
      const r = map(rect)
      ctx.save()
      roundRect(ctx, r.x, r.y, r.w, r.h, Math.min(14, r.w / 10))
      ctx.clip()
      ctx.fillStyle = '#1c1e25'
      ctx.fillRect(r.x, r.y, r.w, r.h)
      const video = tile.querySelector('video')
      const name = tile.querySelector('.m3-tile-name')?.textContent?.trim() ?? ''
      if (video && video.readyState >= 2) {
        const mirrored = getComputedStyle(video).transform.startsWith('matrix(-1')
        drawVideo(ctx, video, r, 'cover', mirrored)
      } else {
        const initials = name
          .replace(/\(you\)/i, '')
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((s) => s[0]?.toUpperCase() ?? '')
          .join('')
        const d = Math.min(r.w, r.h) * 0.36
        ctx.fillStyle = '#3b3f4c'
        ctx.beginPath()
        ctx.arc(r.x + r.w / 2, r.y + r.h / 2, d / 2, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = '#fff'
        ctx.font = `600 ${Math.round(d * 0.4)}px -apple-system, system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(initials || '?', r.x + r.w / 2, r.y + r.h / 2)
      }
      if (name) {
        const fs = Math.max(11, Math.min(16, r.h / 14))
        ctx.font = `500 ${fs}px -apple-system, system-ui, sans-serif`
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        const tw = ctx.measureText(name).width
        ctx.fillStyle = 'rgba(0,0,0,.55)'
        roundRect(ctx, r.x + 8, r.y + r.h - fs - 18, tw + 16, fs + 10, 6)
        ctx.fill()
        ctx.fillStyle = '#fff'
        ctx.fillText(name, r.x + 16, r.y + r.h - fs / 2 - 13)
      }
      if (tile.classList.contains('speaking')) {
        ctx.strokeStyle = '#4f8cff'
        ctx.lineWidth = 3
        roundRect(ctx, r.x + 1.5, r.y + 1.5, r.w - 3, r.h - 3, Math.min(14, r.w / 10))
        ctx.stroke()
      }
      ctx.restore()
    })
  }
}

function drawVideo(
  ctx: CanvasRenderingContext2D,
  v: HTMLVideoElement,
  r: { x: number; y: number; w: number; h: number },
  fit: 'cover' | 'contain',
  mirror = false,
) {
  const vw = v.videoWidth
  const vh = v.videoHeight
  if (!vw || !vh) return
  const s = fit === 'cover' ? Math.max(r.w / vw, r.h / vh) : Math.min(r.w / vw, r.h / vh)
  const dw = vw * s
  const dh = vh * s
  const dx = r.x + (r.w - dw) / 2
  const dy = r.y + (r.h - dh) / 2
  ctx.save()
  ctx.beginPath()
  ctx.rect(r.x, r.y, r.w, r.h)
  ctx.clip()
  if (mirror) {
    ctx.translate(dx + dw, dy)
    ctx.scale(-1, 1)
    ctx.drawImage(v, 0, 0, dw, dh)
  } else {
    ctx.drawImage(v, dx, dy, dw, dh)
  }
  ctx.restore()
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}
