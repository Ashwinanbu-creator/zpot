import { persisted, useStore } from './workspaceStore'

/** Settings that change how sessions behave. Kept on this device. */
export type BellSettings = {
  micId: string
  camId: string
  speakerId: string
  /** Host: start with the microphone on (meeting and class). */
  startMicOn: boolean
  /** Meeting mode guests: turn the camera on when joining. */
  joinCamOnInMeeting: boolean
  joinSound: boolean
  chatSound: boolean
  captionSize: 'sm' | 'md' | 'lg' | 'xl'
  captionContrast: boolean
  captionSpeakerNames: boolean
  strongerFocus: boolean
  reduceMotion: boolean
  /** full: normal. reduced: gentler. off: no animation at all, hover only changes colour. */
  motion: 'full' | 'reduced' | 'off'
  /** '' follows the computer. */
  timeZone: string
  /** '' follows the computer. */
  clock: '' | '12' | '24'
}

export const DEFAULT_SETTINGS: BellSettings = {
  micId: '',
  camId: '',
  speakerId: '',
  startMicOn: true,
  joinCamOnInMeeting: false,
  joinSound: true,
  chatSound: false,
  captionSize: 'md',
  captionContrast: false,
  captionSpeakerNames: true,
  strongerFocus: false,
  reduceMotion: false,
  motion: 'full',
  timeZone: '',
  clock: '',
}

const raw = persisted<Partial<BellSettings>>('bell3.settings', {}, (v): v is Partial<BellSettings> => !!v && typeof v === 'object')

export const settingsStore = {
  get: (): BellSettings => ({ ...DEFAULT_SETTINGS, ...raw.get() }),
  set: (patch: Partial<BellSettings>) => raw.set((prev) => ({ ...prev, ...patch })),
  subscribe: raw.subscribe,
}

export function useSettings(): BellSettings {
  const r = useStore(raw)
  return { ...DEFAULT_SETTINGS, ...r }
}

/** Apply the settings that live in CSS (caption size, reduced motion). */
export function applyDocumentSettings() {
  const run = () => {
    const s = settingsStore.get()
    const root = document.documentElement
    root.dataset.captionSize = s.captionSize
    root.classList.toggle('caption-high-contrast', s.captionContrast)
    root.classList.toggle('caption-hide-speaker', !s.captionSpeakerNames)
    root.classList.toggle('strong-focus', s.strongerFocus)
    const motion = s.motion === 'full' && s.reduceMotion ? 'reduced' : s.motion
    root.classList.toggle('reduce-motion', motion !== 'full')
    root.classList.toggle('motion-off', motion === 'off')
  }
  run()
  return raw.subscribe(run)
}

/* ---------------- sounds ---------------- */

let ctx: AudioContext | null = null
/** A short two-note chime, made on the fly (no audio files). */
export function chime(kind: 'join' | 'chat' | 'test' = 'join') {
  try {
    ctx ??= new AudioContext()
    const notes = kind === 'join' ? [660, 880] : kind === 'chat' ? [990] : [523, 659, 784]
    const t0 = ctx.currentTime + 0.01
    notes.forEach((f, i) => {
      const o = ctx!.createOscillator()
      const g = ctx!.createGain()
      o.type = 'sine'
      o.frequency.value = f
      const start = t0 + i * 0.12
      g.gain.setValueAtTime(0, start)
      g.gain.linearRampToValueAtTime(0.12, start + 0.015)
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.35)
      o.connect(g).connect(ctx!.destination)
      o.start(start)
      o.stop(start + 0.4)
    })
  } catch {
    /* no audio output available */
  }
}

/* ---------------- session history (Statistics) ---------------- */

export type SessionLog = { mode: string; role: 'host' | 'guest'; start: number; end: number; name: string }
export const historyStore = persisted<SessionLog[]>('bell3.history', [], (v): v is SessionLog[] => Array.isArray(v), true)

export function logSession(entry: SessionLog) {
  if (entry.end - entry.start < 30_000) return // a mis-click, not a session
  historyStore.set((list) => [entry, ...list].slice(0, 500))
}

/* ---------------- time ---------------- */

export function clockFormat(s: BellSettings, opts: Intl.DateTimeFormatOptions = {}): Intl.DateTimeFormatOptions {
  return {
    ...opts,
    ...(s.timeZone ? { timeZone: s.timeZone } : {}),
    ...(s.clock ? { hourCycle: s.clock === '12' ? 'h12' : 'h23' } : {}),
  }
}
