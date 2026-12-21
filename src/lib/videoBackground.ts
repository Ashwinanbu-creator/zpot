import { MaskRefiner } from './maskRefiner'
import { CHROMA_FRAG, CHROMA_VERT, compileShader, hexToRgb, type ChromaSettings } from './chromaKey'

/**
 * Zpot's own background compositor.
 *
 * ## Why this exists rather than the library's
 *
 * `@livekit/track-processors` ships a background transformer and Zpot used it
 * for a while. Its compositing shader thresholds the segmentation mask at a
 * hard-coded 0.5:
 *
 *     smoothAlpha = smoothstep(0.5 - grad*2.0, 0.5 + grad*2.0, maskVal)
 *
 * MediaPipe is least confident exactly where a person is thinnest — fingers, a
 * raised hand, the edge of hair — so those pixels fall under 0.5 and get
 * replaced by the background. Hands disappear. Nothing in that library exposes
 * the number, and it has no colour-key mode at all.
 *
 * So the mask is applied here instead, with the threshold and the softness as
 * settings, and with a second way of separating a person from their room: a
 * green screen, keyed by colour. That one is exact where segmentation guesses,
 * which is the whole reason people put a green sheet up.
 *
 * ## How a frame is built
 *
 *   1. the background is drawn — the frame blurred, or a picture
 *   2. the person is drawn over it, carrying an alpha channel
 *   3. the result is handed back as a new VideoFrame
 *
 * Step 2 is where the two methods differ, and the only place they differ:
 * `auto` builds the alpha from MediaPipe's confidence mask, `chroma` from the
 * distance to the key colour. Everything downstream is shared.
 *
 * ## Why canvas rather than one big WebGL pass
 *
 * The blur is the expensive part, and `ctx.filter = 'blur(Npx)'` is a GPU path
 * in Chromium that costs almost nothing to write and nothing to maintain. A
 * hand-rolled separable gaussian would be more code and no faster.
 */

/** Where MediaPipe's runtime and model come from. Both are allowed by the desktop CSP. */
const WASM_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite'

/**
 * Segmentation runs at this interval, not once per frame.
 *
 * The mask has to be read back from the GPU to be used here, and that readback
 * is the most expensive thing in the pipeline. At ~15 Hz against 30 fps video
 * the mask is at most one frame stale, which nobody can see, and the host's
 * machine gets half the work back for the encoder.
 */
const SEGMENT_EVERY_MS = 33

export type Separation = 'auto' | 'chroma'

export type BackgroundFill = { kind: 'blur' } | { kind: 'image'; image: Blob }

export type BackgroundSettings = {
  fill: BackgroundFill
  /** How the person is told apart from the room. */
  separation: Separation
  chroma: ChromaSettings
  /**
   * How much of the uncertain edge counts as *you*, 0..1.
   *
   * The library's fixed behaviour is 0.5. Higher keeps more: hands, fingers,
   * flyaway hair. Too high and a bright wall behind your shoulder comes with
   * you. 0.72 keeps hands without dragging the room along.
   */
  keep: number
  /** Softening across the mask edge, in output pixels. */
  feather: number
  blurRadius: number
}

export const DEFAULT_BACKGROUND: Omit<BackgroundSettings, 'fill' | 'chroma'> = {
  separation: 'auto',
  keep: 0.6,
  feather: 1,
  blurRadius: 14,
}

/* ------------------------------------------------------------------ *
 * Colour keying
 * ------------------------------------------------------------------ */

/**
 * The green-screen shader, driven from a VideoFrame instead of a <video>.
 *
 * Same program as the desktop preview keyer — the alpha it writes is what gets
 * composited over the background here rather than over the workspace.
 */
class ChromaRenderer {
  readonly canvas: HTMLCanvasElement
  private gl: WebGL2RenderingContext
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  private texture: WebGLTexture

  constructor() {
    this.canvas = document.createElement('canvas')
    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      desynchronized: true,
    })
    if (!gl) throw new Error('WebGL2 is not available for the green screen.')
    this.gl = gl

    const program = gl.createProgram()
    if (!program) throw new Error('could not create program')
    const shaders = [
      compileShader(gl, gl.VERTEX_SHADER, CHROMA_VERT),
      compileShader(gl, gl.FRAGMENT_SHADER, CHROMA_FRAG),
    ]
    shaders.forEach((s) => gl.attachShader(program, s))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`)
    }
    gl.useProgram(program)

    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const aPos = gl.getAttribLocation(program, 'a_pos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)

    const texture = gl.createTexture()
    if (!texture) throw new Error('could not create texture')
    this.texture = texture
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)

    for (const name of ['u_tex', 'u_key', 'u_similarity', 'u_smoothness', 'u_spill', 'u_enabled', 'u_texel']) {
      this.uniforms[name] = gl.getUniformLocation(program, name)
    }
    gl.uniform1i(this.uniforms.u_tex, 0)
  }

  render(source: CanvasImageSource, width: number, height: number, settings: ChromaSettings) {
    const { gl } = this
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      source as TexImageSource,
    )
    const [r, g, b] = hexToRgb(settings.keyColor)
    gl.uniform3f(this.uniforms.u_key, r, g, b)
    gl.uniform1f(this.uniforms.u_similarity, settings.similarity)
    gl.uniform1f(this.uniforms.u_smoothness, settings.smoothness)
    gl.uniform1f(this.uniforms.u_spill, settings.spill)
    gl.uniform1f(this.uniforms.u_enabled, 1)
    gl.uniform2f(this.uniforms.u_texel, 1 / Math.max(1, width), 1 / Math.max(1, height))
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return this.canvas
  }

  destroy() {
    const loseContext = this.gl.getExtension('WEBGL_lose_context')
    loseContext?.loseContext()
  }
}

/* ------------------------------------------------------------------ *
 * The transformer
 * ------------------------------------------------------------------ */

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function context2d(canvas: HTMLCanvasElement | OffscreenCanvas): Ctx2D {
  const ctx = canvas.getContext('2d') as Ctx2D | null
  if (!ctx) throw new Error('could not get a 2D context')
  return ctx
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

export class BackgroundTransformer {
  transformer?: TransformStream<VideoFrame, VideoFrame>
  canvas?: HTMLCanvasElement | OffscreenCanvas
  inputVideo?: HTMLVideoElement

  private ctx?: Ctx2D
  private person = makeCanvas(2, 2)
  private personCtx = context2d(this.person)
  private mask = makeCanvas(2, 2)
  private maskCtx = context2d(this.mask)
  private maskImage?: ImageData

  private segmenter?: import('@mediapipe/tasks-vision').ImageSegmenter
  private segmentAt = 0
  private stamp = 0
  private haveMask = false

  private refiner?: MaskRefiner
  private refinerFailed = false
  /** Temporally smoothed person confidence, so edges do not shimmer. */
  private smooth?: Float32Array
  private smoothBytes?: Uint8Array
  private chromaRenderer?: ChromaRenderer
  private background?: ImageBitmap
  private backgroundSource: Blob | null = null

  constructor(public options: BackgroundSettings) {}

  async init({
    outputCanvas,
    inputElement,
  }: {
    outputCanvas: HTMLCanvasElement | OffscreenCanvas
    inputElement: HTMLVideoElement
  }) {
    this.canvas = outputCanvas
    this.inputVideo = inputElement
    this.ctx = context2d(outputCanvas)
    this.transformer = new TransformStream({
      transform: (frame, controller) => this.transform(frame, controller),
    })
    await this.prepare()
  }

  async restart(opts: {
    outputCanvas: HTMLCanvasElement | OffscreenCanvas
    inputElement: HTMLVideoElement
  }) {
    await this.init(opts)
  }

  /** Everything that has to exist before the first frame can be composited. */
  private async prepare() {
    if (this.options.separation === 'auto' && !this.segmenter) {
      const vision = await import('@mediapipe/tasks-vision')
      const fileset = await vision.FilesetResolver.forVisionTasks(WASM_BASE)
      this.segmenter = await vision.ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })
    }
    if (this.options.separation === 'chroma' && !this.chromaRenderer) {
      this.chromaRenderer = new ChromaRenderer()
    }
    await this.loadBackground()
  }

  private async loadBackground() {
    const fill = this.options.fill
    if (fill.kind !== 'image') {
      this.background?.close()
      this.background = undefined
      this.backgroundSource = null
      return
    }
    if (this.backgroundSource === fill.image && this.background) return
    // Decoded straight from the file: no URL to fetch, so nothing to expire.
    const bitmap = await createImageBitmap(fill.image)
    this.background?.close()
    this.background = bitmap
    this.backgroundSource = fill.image
  }

  async update(options: Partial<BackgroundSettings>) {
    const before = this.options
    this.options = { ...before, ...options }
    if (this.options.separation !== before.separation) {
      this.haveMask = false
      await this.prepare()
    } else if (this.options.fill !== before.fill) {
      await this.loadBackground()
    }
  }

  async destroy() {
    this.segmenter?.close()
    this.segmenter = undefined
    this.chromaRenderer?.destroy()
    this.chromaRenderer = undefined
    this.refiner?.destroy()
    this.refiner = undefined
    this.background?.close()
    this.background = undefined
  }

  /* ---------------- per frame ---------------- */

  private transform(
    frame: VideoFrame,
    controller: TransformStreamDefaultController<VideoFrame>,
  ) {
    const width = frame.displayWidth
    const height = frame.displayHeight
    const ctx = this.ctx
    const canvas = this.canvas

    if (!ctx || !canvas || width === 0 || height === 0) {
      controller.enqueue(frame)
      return
    }

    try {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }

      this.drawBackground(ctx, frame, width, height)

      const cutout = this.cutout(frame, width, height)
      ctx.filter = 'none'
      ctx.globalCompositeOperation = 'source-over'
      // No cutout yet — the model is still loading, or the frame had nothing to
      // key. Show the person rather than a blurred room with nobody in it.
      ctx.drawImage(cutout ?? frame, 0, 0, width, height)

      controller.enqueue(new VideoFrame(canvas, { timestamp: frame.timestamp ?? 0 }))
    } catch {
      // A dropped effect must never become a dropped picture.
      controller.enqueue(new VideoFrame(frame, { timestamp: frame.timestamp ?? 0 }))
    } finally {
      frame.close()
    }
  }

  private drawBackground(ctx: Ctx2D, frame: VideoFrame, width: number, height: number) {
    ctx.globalCompositeOperation = 'source-over'
    const fill = this.options.fill

    if (fill.kind === 'image' && this.background) {
      ctx.filter = 'none'
      const bmp = this.background
      // Cover, not stretch: a background squashed to the camera's shape reads
      // as a mistake the moment anything in it has a straight line.
      const scale = Math.max(width / bmp.width, height / bmp.height)
      const w = bmp.width * scale
      const h = bmp.height * scale
      ctx.drawImage(bmp, (width - w) / 2, (height - h) / 2, w, h)
      return
    }

    /**
     * Blurred, and drawn slightly larger than the frame.
     *
     * A blur samples beyond its source, so a blurred image drawn at exactly the
     * canvas size fades to transparent at the edges and leaves a pale border
     * all the way round. Overscaling by the blur radius pushes that falloff off
     * the canvas.
     */
    const r = this.options.blurRadius
    ctx.filter = `blur(${r}px)`
    ctx.drawImage(frame, -r * 2, -r * 2, width + r * 4, height + r * 4)
    ctx.filter = 'none'
  }

  /** The person, with an alpha channel. Null when there is nothing to go on. */
  private cutout(frame: VideoFrame, width: number, height: number) {
    if (this.options.separation === 'chroma') {
      const renderer = this.chromaRenderer
      if (!renderer) return null
      return renderer.render(frame, width, height, this.options.chroma)
    }

    if (!this.updateMask(frame)) return null

    // Sharp, edge-following cutout on the GPU; falls back to the 2D path below.
    if (this.refiner) {
      try {
        const keep = Math.min(0.85, Math.max(0.3, this.options.keep))
        const edge = 0.08 + Math.min(10, this.options.feather) * 0.012
        return this.refiner.render(frame as unknown as TexImageSource, width, height, keep, edge) as CanvasImageSource
      } catch {
        this.refiner = undefined
        this.refinerFailed = true
      }
    }

    if (this.person.width !== width || this.person.height !== height) {
      this.person.width = width
      this.person.height = height
    }
    const pctx = this.personCtx
    pctx.globalCompositeOperation = 'source-over'
    pctx.filter = 'none'
    pctx.clearRect(0, 0, width, height)
    pctx.drawImage(frame, 0, 0, width, height)

    /**
     * `destination-in` keeps the frame only where the mask is opaque.
     *
     * The blur here is the soft edge. The mask arrives at 256x256 and is being
     * stretched over a 720p frame, so its staircase is several pixels wide by
     * the time it lands; feathering it is what turns a cut-out into an edge.
     */
    pctx.globalCompositeOperation = 'destination-in'
    pctx.filter = `blur(${this.options.feather}px)`
    pctx.drawImage(this.mask as CanvasImageSource, 0, 0, width, height)
    pctx.globalCompositeOperation = 'source-over'
    pctx.filter = 'none'
    return this.person as CanvasImageSource
  }

  /**
   * Refresh the alpha mask, at most every SEGMENT_EVERY_MS.
   *
   * Returns whether there is a mask worth using — false only before the very
   * first successful segmentation.
   */
  private updateMask(frame: VideoFrame) {
    const segmenter = this.segmenter
    if (!segmenter) return false

    const now = performance.now()
    if (now - this.segmentAt < SEGMENT_EVERY_MS && this.haveMask) return true
    this.segmentAt = now
    // MediaPipe requires strictly increasing timestamps in VIDEO mode.
    this.stamp += 1

    try {
      segmenter.segmentForVideo(frame, this.stamp, (result) => {
        const confidence = result.confidenceMasks?.[0]
        if (!confidence) return
        const w = confidence.width
        const h = confidence.height
        const values = confidence.getAsUint8Array()

        // Temporal smoothing: rises fast (a raised hand appears at once),
        // falls a little slower (no flicker at the edge of hair).
        const n = values.length
        if (!this.smooth || this.smooth.length !== n) {
          this.smooth = Float32Array.from(values)
          this.smoothBytes = new Uint8Array(n)
        }
        const sm = this.smooth
        const sb = this.smoothBytes!
        for (let i = 0; i < n; i++) {
          const v = values[i]
          const prev = sm[i]
          const nv = prev + (v - prev) * (v > prev ? 0.75 : 0.5)
          sm[i] = nv
          sb[i] = nv
        }
        if (!this.refiner && !this.refinerFailed) {
          try {
            this.refiner = new MaskRefiner()
          } catch {
            this.refinerFailed = true
          }
        }
        if (this.refiner) {
          this.refiner.setMask(sb, w, h)
          this.haveMask = true
          result.close()
          return
        }

        if (this.mask.width !== w || this.mask.height !== h) {
          this.mask.width = w
          this.mask.height = h
          this.maskImage = this.maskCtx.createImageData(w, h)
        }
        const image = this.maskImage
        if (!image) return

        /**
         * confidenceMasks[0] is the *person*: high where the model is sure
         * there is somebody, measured rather than assumed — reading it the
         * other way round blurs the face and leaves the room sharp, which is
         * exactly what the first attempt did.
         *
         * The alpha ramp is built around `keep` rather than around a fixed
         * midpoint. That is the entire difference between this and the
         * library's fixed 0.5, and the reason a raised hand survives.
         */
        const mid = 255 * (1 - this.options.keep)
        const band = 46
        const lo = mid - band
        const span = band * 2
        const data = image.data
        for (let i = 0, p = 3; i < values.length; i++, p += 4) {
          const person = values[i]
          const t = (person - lo) / span
          data[p] = t <= 0 ? 0 : t >= 1 ? 255 : Math.round(t * 255)
        }
        this.maskCtx.putImageData(image, 0, 0)
        this.haveMask = true
        result.close()
      })
    } catch {
      return this.haveMask
    }
    return this.haveMask
  }
}
