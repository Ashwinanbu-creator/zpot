/**
 * The background you start every session with (Settings → Video & effects).
 * You can still change it during a meeting; this is only the starting point.
 */
import type { BackgroundChoice } from './background'
import { DEFAULT_CHROMA, type ChromaSettings } from './chromaKey'
import { persisted, useStore } from './workspaceStore'

export type SavedBackground = {
  mode: 'none' | 'blur' | 'image'
  /** For images: a JPEG data URL (kept on this computer only). */
  image?: string
  name?: string
  /** Preset id, so the tile can show as selected. */
  preset?: string
  greenScreen: boolean
  keyColor?: string
}

const NONE: SavedBackground = { mode: 'none', greenScreen: false }
export const defaultBgStore = persisted<SavedBackground>('bell3.background', NONE, (v): v is SavedBackground => !!v && typeof v === 'object')
export const useDefaultBackground = () => useStore(defaultBgStore)

/* ---------------- built-in backgrounds ----------------
 * Real photos shipped in public/backgrounds (Unsplash License: free to use in
 * an app, no credit needed). The gradient and shape are only a fallback, drawn
 * if a photo ever fails to load, so a session never starts without one. */

const photo = (file: string) => `${import.meta.env.BASE_URL}backgrounds/${file}`

export const PRESETS: { id: string; name: string; src: string; stops: string[]; shape?: 'window' | 'shelf' | 'waves' }[] = [
  { id: 'studio', name: 'Studio', src: photo('studio.jpg'), stops: ['#2b2f3a', '#11131a'], shape: 'shelf' },
  { id: 'office', name: 'Bright office', src: photo('office.jpg'), stops: ['#e9e4da', '#c9c1b2'], shape: 'window' },
  { id: 'ocean', name: 'Ocean', src: photo('ocean.jpg'), stops: ['#0ea5e9', '#1e3a8a'], shape: 'waves' },
  { id: 'sunset', name: 'Sunset', src: photo('sunset.jpg'), stops: ['#f97316', '#be185d'], shape: 'waves' },
  { id: 'forest', name: 'Forest', src: photo('forest.jpg'), stops: ['#4d7c0f', '#14532d'] },
]

/** The preset's photo, for a tile's background-image. */
export const presetPhoto = (id: string) => (PRESETS.find((x) => x.id === id) ?? PRESETS[0]).src

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not load the background photo'))
    img.src = src
  })
}

/** The photo drawn to fill w×h (cropped from the centre, like object-fit: cover). */
async function drawPhoto(id: string, w = 1280, h = 720): Promise<HTMLCanvasElement> {
  const img = await loadImage(presetPhoto(id))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight)
  const dw = img.naturalWidth * scale
  const dh = img.naturalHeight * scale
  c.getContext('2d')!.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
  return c
}

export function drawPreset(id: string, w = 1280, h = 720): HTMLCanvasElement {
  const p = PRESETS.find((x) => x.id === id) ?? PRESETS[0]
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!
  const grad = g.createLinearGradient(0, 0, w, h)
  p.stops.forEach((s, i) => grad.addColorStop(i / (p.stops.length - 1), s))
  g.fillStyle = grad
  g.fillRect(0, 0, w, h)
  g.globalAlpha = 0.14
  g.fillStyle = '#fff'
  if (p.shape === 'window') {
    for (let i = 0; i < 3; i++) g.fillRect(w * 0.08 + i * w * 0.15, h * 0.12, w * 0.12, h * 0.5)
  } else if (p.shape === 'shelf') {
    for (let i = 0; i < 3; i++) g.fillRect(w * 0.62, h * (0.22 + i * 0.2), w * 0.3, h * 0.025)
    for (let i = 0; i < 9; i++) g.fillRect(w * 0.63 + i * 26, h * 0.14 + (i % 3) * 6, 16, h * 0.08 - (i % 3) * 6)
  } else if (p.shape === 'waves') {
    for (let k = 0; k < 4; k++) {
      g.beginPath()
      g.moveTo(0, h * (0.62 + k * 0.1))
      for (let x = 0; x <= w; x += 20) g.lineTo(x, h * (0.62 + k * 0.1) + Math.sin(x / 90 + k) * 14)
      g.lineTo(w, h)
      g.lineTo(0, h)
      g.fill()
    }
  }
  g.globalAlpha = 1
  return c
}

const toBlob = (c: HTMLCanvasElement) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not draw the background'))), 'image/jpeg', 0.9))

export async function presetBlob(id: string) {
  try {
    return await toBlob(await drawPhoto(id))
  } catch {
    return toBlob(drawPreset(id))
  }
}

/** A picked photo, scaled to at most 1280 px wide, as a data URL to store. */
export async function fileToStoredImage(file: Blob): Promise<string> {
  const bmp = await createImageBitmap(file)
  const scale = Math.min(1, 1280 / bmp.width)
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * scale)
  c.height = Math.round(bmp.height * scale)
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.85)
}

async function dataUrlToBlob(url: string): Promise<Blob> {
  return (await fetch(url)).blob()
}

/** What to apply when a session starts. */
export async function savedToChoice(s: SavedBackground = defaultBgStore.get()): Promise<BackgroundChoice> {
  try {
    if (s.mode === 'blur') return { mode: 'blur' }
    if (s.mode === 'image') {
      if (s.preset) return { mode: 'image', image: await presetBlob(s.preset), name: s.name || 'Background' }
      if (s.image) return { mode: 'image', image: await dataUrlToBlob(s.image), name: s.name || 'Background' }
    }
  } catch {
    /* fall through to none */
  }
  return { mode: 'none' }
}

export function savedChroma(s: SavedBackground = defaultBgStore.get()): ChromaSettings {
  return { ...DEFAULT_CHROMA, enabled: s.greenScreen && s.mode !== 'none', keyColor: s.keyColor || DEFAULT_CHROMA.keyColor }
}

export const sameBackground = (a: SavedBackground, b: SavedBackground) =>
  a.mode === b.mode && (a.preset ?? '') === (b.preset ?? '') && (a.image ?? '') === (b.image ?? '') && !!a.greenScreen === !!b.greenScreen
