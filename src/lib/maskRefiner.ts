/**
 * Edge-aware mask upsampling (joint bilateral), on the GPU.
 *
 * MediaPipe's selfie mask is 256x256. Stretched over a 720p frame and blurred,
 * it gives the soft halo people notice around hair and shoulders. Here every
 * output pixel looks at the low-res mask around it, but weights each sample by
 * how similar the *camera colour* there is to its own colour. The mask edge
 * therefore snaps to the real edge in the picture — the technique Google Meet
 * describes for its backgrounds — and a narrow ramp afterwards keeps it crisp
 * without stair-steps.
 *
 * Output: the camera frame with the refined alpha, ready to draw over a background.
 */

const VERT = `#version 300 es
in vec2 p;
out vec2 uv;
void main() {
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`

const FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 outColor;
uniform sampler2D u_frame;
uniform sampler2D u_mask;
uniform vec2 u_maskTexel;   // 1 / mask size
uniform float u_mid;        // alpha midpoint (from "keep")
uniform float u_edge;       // half-width of the final ramp, 0..0.5
uniform float u_sigmaColor; // colour similarity scale

void main() {
  vec3 c0 = texture(u_frame, uv).rgb;
  float sum = 0.0;
  float wsum = 0.0;
  // 7x7 taps in mask space (~3 mask texels each way, ~8 output px at 720p).
  for (int y = -3; y <= 3; y++) {
    for (int x = -3; x <= 3; x++) {
      vec2 o = vec2(float(x), float(y)) * u_maskTexel;
      vec2 q = uv + o;
      float m = texture(u_mask, q).r;
      vec3 c = texture(u_frame, q).rgb;
      vec3 d = c - c0;
      float wc = exp(-dot(d, d) / u_sigmaColor);
      float ws = exp(-float(x * x + y * y) / 8.0);
      float w = wc * ws;
      sum += m * w;
      wsum += w;
    }
  }
  float m = sum / max(wsum, 1e-5);
  float a = smoothstep(u_mid - u_edge, u_mid + u_edge, m);
  outColor = vec4(c0, a);
}`

export class MaskRefiner {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas
  private gl: WebGL2RenderingContext
  private frameTex: WebGLTexture
  private maskTex: WebGLTexture
  private u: Record<string, WebGLUniformLocation | null> = {}

  constructor() {
    this.canvas =
      typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(2, 2) : document.createElement('canvas')
    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      desynchronized: true,
    }) as WebGL2RenderingContext | null
    if (!gl) throw new Error('WebGL2 is not available')
    this.gl = gl
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT))
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG))
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link')
    gl.useProgram(prog)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, 'p')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    for (const n of ['u_frame', 'u_mask', 'u_maskTexel', 'u_mid', 'u_edge', 'u_sigmaColor']) {
      this.u[n] = gl.getUniformLocation(prog, n)
    }
    const tex = (unit: number) => {
      const t = gl.createTexture()!
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, t)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      return t
    }
    this.frameTex = tex(0)
    this.maskTex = tex(1)
    gl.uniform1i(this.u.u_frame, 0)
    gl.uniform1i(this.u.u_mask, 1)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  }

  /** Upload a new low-res mask (one byte per pixel, 0..255 = person confidence). */
  setMask(values: Uint8Array, w: number, h: number) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, values)
    gl.uniform2f(this.u.u_maskTexel, 1 / w, 1 / h)
  }

  render(frame: TexImageSource, width: number, height: number, keep: number, edge: number) {
    const gl = this.gl
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.frameTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame)
    gl.uniform1f(this.u.u_mid, 1 - keep)
    gl.uniform1f(this.u.u_edge, edge)
    gl.uniform1f(this.u.u_sigmaColor, 0.012)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return this.canvas
  }

  destroy() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
