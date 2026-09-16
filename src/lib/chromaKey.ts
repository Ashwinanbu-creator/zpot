/**
 * WebGL2 chroma keyer.
 *
 * Keys in YCbCr chroma space rather than RGB: the distance from the key colour
 * is measured on the Cb/Cr plane only, so shadows and highlights on the subject
 * (which move luma, not chroma) survive, and the green spill on hair and
 * shoulders can be pulled down separately.
 *
 * Output is an RGBA canvas with real alpha — it is laid straight over the
 * workspace, so the host appears to stand in front of whatever is on screen.
 */

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2((a_pos.x + 1.0) * 0.5, 1.0 - (a_pos.y + 1.0) * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

const FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec3  u_key;        // key colour, linear 0..1 RGB
uniform float u_similarity; // how close to the key counts as background
uniform float u_smoothness; // width of the soft edge
uniform float u_spill;      // how hard to pull residual green off the subject
uniform float u_enabled;

vec2 rgbToCbCr(vec3 c) {
  float y  = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  return vec2(c.b - y, c.r - y);
}

void main() {
  vec4 src = texture(u_tex, v_uv);

  if (u_enabled < 0.5) {
    outColor = src;
    return;
  }

  vec2 keyCbCr = rgbToCbCr(u_key);
  vec2 pxCbCr  = rgbToCbCr(src.rgb);

  float dist = distance(keyCbCr, pxCbCr);

  // 0 at the key colour, 1 well away from it. The max() keeps the two edges
  // apart: GLSL leaves smoothstep undefined when edge0 >= edge1, and a hard key
  // (smoothness 0) would otherwise evaluate 0.0/0.0 right along the boundary.
  float alpha = smoothstep(u_similarity, u_similarity + max(u_smoothness, 1e-4), dist);

  // Spill suppression: where the pixel is still greener than the average of
  // the other two channels, pull green back towards that average.
  vec3 rgb = src.rgb;
  float desat = mix(rgb.g, (rgb.r + rgb.b) * 0.5, u_spill);
  rgb.g = min(rgb.g, desat);

  outColor = vec4(rgb, src.a * alpha);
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
  smoothness: 0.08,
  spill: 0.55,
}

function hexToRgb(hex: string): [number, number, number] {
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

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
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
    this.shaders = [compile(gl, gl.VERTEX_SHADER, VERT), compile(gl, gl.FRAGMENT_SHADER, FRAG)]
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

    for (const name of ['u_tex', 'u_key', 'u_similarity', 'u_smoothness', 'u_spill', 'u_enabled']) {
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
