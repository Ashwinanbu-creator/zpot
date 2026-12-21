/**
 * WebGL2 chroma keyer, built the way broadcast keyers are.
 *
 * ## The matte: a colour *ratio*, not a colour distance
 *
 * The first version measured how far each pixel's chroma sat from the key
 * colour. That has a flaw that matters on real backdrops: a cloth is never lit
 * evenly, and a creased or shadowed patch of green has the same hue but less
 * of it, so it lands far from the key and stays on screen as a dark smear
 * beside the teacher.
 *
 * So the matte here is the classic colour-difference measure (Vlahos): how far
 * the backdrop's dominant channel exceeds the other two — taken as a *share of
 * that channel's own brightness*, which a shadow scales away. Half-lit green
 * and fully-lit green give the same answer; skin, hair, teeth and white shirts
 * have no green excess at all and give zero. Near-black pixels are held as
 * foreground, because noise in dark hair can momentarily look green.
 *
 * The dominant channel is taken from the key colour, so a blue screen works
 * without a separate mode.
 *
 * ## Edges
 *
 * Each pixel's matte is averaged with its eight neighbours (a 3x3 Gaussian),
 * then lightly clipped. Deciding pixel by pixel left the outline fizzing and the
 * backdrop speckled with single surviving pixels; the average settles both, and
 * the clip keeps a crisp edge rather than a halo.
 *
 * ## Spill
 *
 * Green bounced off the cloth onto hair and shoulders is removed by limiting
 * the dominant channel to the average of the other two — and the brightness that
 * removes is put back as neutral grey. Without that restore, despilled edges
 * turn darker than the subject and read as a dark outline. It is stronger at
 * the edge, where spill is worst, than in the middle of the face.
 *
 * Output is an RGBA canvas with real alpha — it is laid straight over the
 * workspace, so the host appears to stand in front of whatever is on screen.
 */

export const CHROMA_VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2((a_pos.x + 1.0) * 0.5, 1.0 - (a_pos.y + 1.0) * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

export const CHROMA_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec3  u_key;        // key colour, 0..1 RGB
uniform float u_similarity; // how much of the backdrop's character still counts as backdrop
uniform float u_smoothness; // width of the soft edge
uniform float u_spill;      // how hard to pull residual green off the subject
uniform float u_enabled;
uniform vec2  u_texel;      // one pixel, in uv; zero falls back to a single tap

// The key's strongest channel, one-hot.
vec3 dominantOf(vec3 k) {
  if (k.g >= k.r && k.g >= k.b) return vec3(0.0, 1.0, 0.0);
  if (k.b >= k.r) return vec3(0.0, 0.0, 1.0);
  return vec3(1.0, 0.0, 0.0);
}

float othersMax(vec3 c, vec3 dom) {
  vec3 rest = c * (1.0 - dom);
  return max(max(rest.r, rest.g), rest.b);
}

// Excess of the dominant channel over the others, as a share of the dominant
// channel itself. A shadow scales both and leaves this unchanged.
float excessRatio(vec3 c, vec3 dom) {
  float d = dot(c, dom);
  return (d - othersMax(c, dom)) / max(d, 0.02);
}

// 1 = subject, 0 = backdrop.
float alphaAt(vec2 uv, vec3 dom, float keyRatio, float lo, float hi) {
  vec3 c = texture(u_tex, uv).rgb;
  float m = excessRatio(c, dom) / max(keyRatio, 1e-3);
  // Near-black is foreground whatever its tint: dark hair is noisy.
  m *= smoothstep(0.03, 0.12, dot(c, dom));
  return 1.0 - smoothstep(lo, hi, m);
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (u_enabled < 0.5) {
    outColor = src;
    return;
  }

  vec3  dom      = dominantOf(u_key);
  float keyRatio = max(excessRatio(u_key, dom), 0.05);
  // Backdrop from 'hi' upwards, subject from 'lo' downwards. Mapped so the
  // default sliders (0.16, 0.08) land on 0.95 / 0.70 — the best of a sweep over
  // a test frame with a known matte, scored on backdrop left showing, subject
  // eaten and soft-edge error, in both even and harsh, noisy light.
  float hi = clamp(1.03 - u_similarity * 0.5, 0.3, 0.99);
  float lo = max(hi - (0.05 + u_smoothness * 2.5), 0.0);

  // 3x3 Gaussian of the matte.
  vec2 t = u_texel;
  float a = alphaAt(v_uv, dom, keyRatio, lo, hi) * 4.0;
  a += (alphaAt(v_uv + vec2( t.x, 0.0), dom, keyRatio, lo, hi)
      + alphaAt(v_uv + vec2(-t.x, 0.0), dom, keyRatio, lo, hi)
      + alphaAt(v_uv + vec2(0.0,  t.y), dom, keyRatio, lo, hi)
      + alphaAt(v_uv + vec2(0.0, -t.y), dom, keyRatio, lo, hi)) * 2.0;
  a += alphaAt(v_uv + t, dom, keyRatio, lo, hi)
     + alphaAt(v_uv - t, dom, keyRatio, lo, hi)
     + alphaAt(v_uv + vec2(t.x, -t.y), dom, keyRatio, lo, hi)
     + alphaAt(v_uv + vec2(-t.x, t.y), dom, keyRatio, lo, hi);
  float alpha = smoothstep(0.06, 0.94, a / 16.0);

  // Despill with luminance restore; strongest where the subject meets the cloth.
  vec3  rgb   = src.rgb;
  float d     = dot(rgb, dom);
  // The average of the other two, not the brighter: on skin, red runs well
  // above blue, and limiting to red alone left a visible green rim.
  float limit = dot(rgb, 1.0 - dom) * 0.5;
  float strength = clamp(u_spill * (1.0 + (1.0 - alpha)), 0.0, 1.0);
  float target = mix(d, min(d, limit), strength);
  float removed = d - target;
  rgb -= dom * removed;
  rgb += vec3(removed * dot(dom, vec3(0.299, 0.587, 0.114)));

  outColor = vec4(clamp(rgb, 0.0, 1.0), src.a * alpha);
}`

export type ChromaSettings = {
  enabled: boolean
  keyColor: string // hex, e.g. "#00b140"
  similarity: number // 0.01 .. 0.60
  smoothness: number // 0.00 .. 0.40
  spill: number // 0.00 .. 1.00
}

export const DEFAULT_CHROMA: ChromaSettings = {
  enabled: true,
  keyColor: '#00b140', // standard "digital green" backdrop
  similarity: 0.16,
  smoothness: 0.045,
  spill: 0.55,
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean
  const n = parseInt(full, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

export function compileShader(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('could not create shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`shader compile failed: ${log}`)
  }
  return shader
}

/**
 * Read the backdrop's real colour off the camera.
 *
 * A fixed "digital green" almost never matches the cloth on the wall: room
 * light shifts it, and a light, yellowish green — a common, cheap backdrop — is
 * far enough from #00b140 that its edges never key cleanly however the sliders
 * are set. This looks at the border of the frame, where the backdrop is and the
 * person usually is not, keeps the pixels whose strongest channel clearly leads
 * (the cloth), and returns their per-channel median: a median so a stray poster
 * or a shoulder at the edge does not drag it.
 *
 * Null when there is not enough backdrop at the border to be sure — better to
 * keep the current colour than to key on a guess.
 */
export function sampleKeyColor(source: CanvasImageSource, width: number, height: number): string | null {
  const w = 96
  const h = Math.max(1, Math.round((w * height) / Math.max(1, width)))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(source, 0, 0, w, h)
  const { data } = ctx.getImageData(0, 0, w, h)
  const band = Math.max(2, Math.round(w * 0.14))
  const rs: number[] = []
  const gs: number[] = []
  const bs: number[] = []
  let considered = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // The sides and the top: the backdrop. The bottom is usually shoulders.
      const border = x < band || x >= w - band || y < Math.round(h * 0.18)
      if (!border) continue
      considered++
      const i = (y * w + x) * 4
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const top = Math.max(r, g, b)
      const rest = top === g ? Math.max(r, b) : top === b ? Math.max(r, g) : Math.max(g, b)
      if (top < 35 || top - rest < top * 0.12) continue
      rs.push(r)
      gs.push(g)
      bs.push(b)
    }
  }
  if (considered === 0 || rs.length < considered * 0.25) return null
  const median = (v: number[]) => v.sort((p, q) => p - q)[v.length >> 1]
  const hex = (n: number) => n.toString(16).padStart(2, '0')
  return `#${hex(median(rs))}${hex(median(gs))}${hex(median(bs))}`
}

/**
 * sampleKeyColor, from a camera track rather than an element.
 *
 * Takes the *raw* camera: LiveKit keeps the unprocessed source on
 * `mediaStreamTrack` even with a background processor attached, and sampling
 * the processed picture would read the replacement background, not the cloth.
 */
export async function sampleKeyColorFromTrack(track: MediaStreamTrack): Promise<string | null> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([track])
  try {
    await video.play()
    // A camera's first frames are dark while its exposure settles.
    await new Promise((resolve) => setTimeout(resolve, 700))
    if (!video.videoWidth) return null
    return sampleKeyColor(video, video.videoWidth, video.videoHeight)
  } catch {
    return null
  } finally {
    video.pause()
    video.srcObject = null
  }
}

export class ChromaKeyer {
  private gl: WebGL2RenderingContext
  private program: WebGLProgram
  private texture: WebGLTexture
  private buffer: WebGLBuffer
  private shaders: WebGLShader[] = []
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  private raf = 0
  private running = false

  readonly canvas: HTMLCanvasElement
  settings: ChromaSettings = { ...DEFAULT_CHROMA }

  constructor(
    private video: HTMLVideoElement,
    width = 960,
    height = 540,
  ) {
    this.canvas = document.createElement('canvas')
    this.canvas.width = width
    this.canvas.height = height

    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      desynchronized: true,
    })
    if (!gl) throw new Error('WebGL2 is not available')
    this.gl = gl

    const program = gl.createProgram()
    if (!program) throw new Error('could not create program')
    this.shaders = [compileShader(gl, gl.VERTEX_SHADER, CHROMA_VERT), compileShader(gl, gl.FRAGMENT_SHADER, CHROMA_FRAG)]
    this.shaders.forEach((s) => gl.attachShader(program, s))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`)
    }
    this.program = program
    gl.useProgram(program)

    const buffer = gl.createBuffer()
    if (!buffer) throw new Error('could not create buffer')
    this.buffer = buffer
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]), // one oversized triangle
      gl.STATIC_DRAW,
    )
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
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)

    for (const name of ['u_tex', 'u_key', 'u_similarity', 'u_smoothness', 'u_spill', 'u_enabled', 'u_texel']) {
      this.uniforms[name] = gl.getUniformLocation(program, name)
    }
    gl.uniform1i(this.uniforms.u_tex, 0)
  }

  update(patch: Partial<ChromaSettings>) {
    this.settings = { ...this.settings, ...patch }
  }

  start() {
    if (this.running) return
    this.running = true
    const draw = () => {
      if (!this.running) return
      this.raf = requestAnimationFrame(draw)
      const { video, gl } = this
      if (video.readyState < 2 || video.videoWidth === 0) {
        // Camera is off or still opening — clear, so the last frame from the
        // previous session is not left frozen over the workspace.
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        return
      }

      // Match the canvas to the camera's aspect once it is known.
      const targetH = Math.round((this.canvas.width * video.videoHeight) / video.videoWidth)
      if (targetH > 0 && this.canvas.height !== targetH) this.canvas.height = targetH

      gl.viewport(0, 0, this.canvas.width, this.canvas.height)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)

      const [r, g, b] = hexToRgb(this.settings.keyColor)
      gl.uniform3f(this.uniforms.u_key, r, g, b)
      gl.uniform1f(this.uniforms.u_similarity, this.settings.similarity)
      gl.uniform1f(this.uniforms.u_smoothness, this.settings.smoothness)
      gl.uniform1f(this.uniforms.u_spill, this.settings.spill)
      gl.uniform1f(this.uniforms.u_enabled, this.settings.enabled ? 1 : 0)
      // The neighbourhood is measured in camera pixels, not canvas pixels.
      gl.uniform2f(this.uniforms.u_texel, 1 / video.videoWidth, 1 / video.videoHeight)

      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    draw()
  }

  stop() {
    this.running = false
    cancelAnimationFrame(this.raf)
  }

  destroy() {
    this.stop()
    const { gl } = this
    gl.deleteTexture(this.texture)
    gl.deleteBuffer(this.buffer)
    this.shaders.forEach((s) => gl.deleteShader(s))
    gl.deleteProgram(this.program)
    // Chromium keeps a hard cap on live WebGL contexts and force-loses the
    // oldest when it is hit. Hand this one back explicitly rather than waiting
    // for GC to get round to it.
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
