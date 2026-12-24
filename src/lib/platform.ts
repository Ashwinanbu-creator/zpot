import type { BellConfig, Profile, RecordingResult, RecordingTarget } from '../types'

export const isBrowser = !window.bell

/** Windows needs room in the title bar for Chromium's window-control overlay. */
function applyPlatformClass() {
  const platform = isBrowser ? 'web' : window.bell.platform
  const root = document.documentElement
  root.classList.toggle('mac', platform === 'darwin')
  root.classList.toggle('win', platform === 'win32')
  root.classList.toggle('linux', platform === 'linux')
  window.bell?.onFullscreen?.((on) => root.classList.toggle('fullscreen', on))
}

/* ------------------------------------------------------------------ *
 * Recording, in a browser
 *
 * The desktop app streams chunks over IPC and the main process appends them to
 * a file. A web page has no such luxury, but it has the next best thing: the
 * File System Access API hands back a writable stream straight to a file the
 * person picked, so chunks go to disk as they are produced here too. Nothing is
 * accumulated in memory, which is the only way an hour-long class is survivable.
 *
 * Safari and Firefox have no such API. Rather than pretend — by buffering the
 * whole recording and hoping the tab survives — recording is simply unavailable
 * there, and the UI says so before the host commits to a class.
 * ------------------------------------------------------------------ */

type WritableFileStream = {
  write(data: Uint8Array | ArrayBuffer | Blob): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}
type SaveFileHandle = {
  name: string
  createWritable(): Promise<WritableFileStream>
}
type SavePicker = (options: {
  suggestedName?: string
  types?: { description: string; accept: Record<string, string[]> }[]
}) => Promise<SaveFileHandle>

function savePicker(): SavePicker | null {
  const w = window as unknown as { showSaveFilePicker?: SavePicker }
  return typeof w.showSaveFilePicker === 'function' ? w.showSaveFilePicker : null
}

/* ------------------------------------------------------------------ *
 * A remembered folder
 *
 * Asking where to put the file every single time is the thing that makes
 * recording in a browser feel worse than the desktop app: a host who saves
 * three clips in a lesson answers three dialogs, mid-sentence, in front of the
 * class. The File System Access API can do better — showDirectoryPicker hands
 * back a handle that survives a reload, so Zpot asks once and writes there
 * afterwards, naming the files itself.
 *
 * The handle cannot go in localStorage: it is a live object, not a string, and
 * only IndexedDB's structured clone can store it. Hence the small wrapper.
 * ------------------------------------------------------------------ */

type DirHandle = {
  name: string
  getFileHandle(name: string, options?: { create?: boolean }): Promise<SaveFileHandle>
  queryPermission(d: { mode: 'readwrite' }): Promise<PermissionState>
  requestPermission(d: { mode: 'readwrite' }): Promise<PermissionState>
}
type DirectoryPicker = (options?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<DirHandle>

function directoryPicker(): DirectoryPicker | null {
  const w = window as unknown as { showDirectoryPicker?: DirectoryPicker }
  return typeof w.showDirectoryPicker === 'function' ? w.showDirectoryPicker : null
}

const DB_NAME = 'bell'
const DB_STORE = 'handles'
const DIR_KEY = 'recordingsDir'

function idb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open(DB_NAME, 1)
      open.onupgradeneeded = () => open.result.createObjectStore(DB_STORE)
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function readDirHandle(): Promise<DirHandle | null> {
  const db = await idb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const req = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(DIR_KEY)
      req.onsuccess = () => resolve((req.result as DirHandle) ?? null)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function writeDirHandle(handle: DirHandle | null): Promise<void> {
  const db = await idb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const store = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE)
      const req = handle ? store.put(handle, DIR_KEY) : store.delete(DIR_KEY)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

/**
 * The chosen folder, if it is still usable.
 *
 * Permission can lapse between sessions, and re-requesting it needs a user
 * gesture. Every caller here is inside one — pressing Record, or the hotkey
 * that saves a clip — so asking is safe; `prompt` becomes a dialog, and a
 * refusal falls back to the save picker rather than losing the recording.
 */
async function usableDir(ask: boolean): Promise<DirHandle | null> {
  const handle = await readDirHandle()
  if (!handle) return null
  try {
    let state = await handle.queryPermission({ mode: 'readwrite' })
    if (state === 'prompt' && ask) state = await handle.requestPermission({ mode: 'readwrite' })
    return state === 'granted' ? handle : null
  } catch {
    return null
  }
}

/** `Zpot - Booking reading class 4F7K2M - 22 Sep 14-05.mp4` */
function autoName(meta: { className: string; code: string; container: string; kind?: 'meeting' | 'class' }, kind: 'class' | 'clip') {
  const safe = `${meta.className} ${meta.code}`.replace(/[^\w\s-]/g, ' ').replace(/\s+/g, ' ').trim()
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${pad(d.getDate())} ${d.toLocaleString('en', { month: 'short' })} ${pad(d.getHours())}-${pad(d.getMinutes())}`
  const label = kind === 'clip' ? 'clip ' : meta.kind === 'meeting' ? 'meeting ' : ''
  return `Zpot ${label}- ${safe} - ${stamp}.${meta.container}`
}

/**
 * Open a file to write, without asking if we already have somewhere to put it.
 *
 * Falls back to the save dialog when no folder has been chosen, when its
 * permission has gone, or when the browser has no directory picker at all —
 * so the feature degrades to what it did before rather than failing.
 */
async function openTarget(
  meta: { className: string; code: string; container: 'mp4' | 'webm'; kind?: 'meeting' | 'class' },
  kind: 'class' | 'clip',
): Promise<SaveFileHandle> {
  const dir = await usableDir(true)
  if (dir) {
    try {
      return await dir.getFileHandle(autoName(meta, kind), { create: true })
    } catch {
      /* Folder moved, or is read-only now. Ask instead of losing the file. */
    }
  }
  const pick = savePicker()
  if (!pick) {
    throw new Error(
      'This browser cannot save to disk. Use Chrome or Edge on a computer, or host from the ' +
        'Zpot desktop app.',
    )
  }
  return pick({
    suggestedName: autoName(meta, kind),
    types: [
      meta.container === 'mp4'
        ? { description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }
        : { description: 'WebM video', accept: { 'video/webm': ['.webm'] } },
    ],
  })
}

let webRecording: { writable: WritableFileStream; name: string; bytes: number } | null = null
/** The precorder's sink, separate so a clip and the full class can write at once. */
let webClip: { writable: WritableFileStream; name: string; bytes: number } | null = null

/**
 * In-page subscribers for "save the last N minutes".
 *
 * The desktop app gets these from the application menu's accelerators. A web
 * page has no menu, so BrowserHostScreen listens for the keys itself and calls
 * through here — same contract, different source of the keypress.
 */
const clipSubscribers = new Set<(minutes: number) => void>()

export function fireSaveClip(minutes: number) {
  for (const fn of clipSubscribers) fn(minutes)
}

/** The transcript cannot reuse the file picker, so it arrives as a download. */
function offerDownload(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // Revoking immediately can beat the download starting in some builds.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const browserRecording = {
  async start(meta: { className: string; code: string; container: 'mp4' | 'webm'; kind?: 'meeting' | 'class' }): Promise<RecordingTarget> {
    if (webRecording) throw new Error('A recording is already running.')
    // Named and placed by Zpot when a folder has been chosen; a dialog only if
    // one has not. The host presses Record and goes back to teaching.
    const handle = await openTarget(meta, 'class')
    const writable = await handle.createWritable()
    webRecording = { writable, name: handle.name, bytes: 0 }
    return { path: handle.name, folder: '', name: handle.name }
  },

  async write(chunk: Uint8Array): Promise<boolean> {
    const active = webRecording
    if (!active) return false
    try {
      await active.writable.write(chunk)
      active.bytes += chunk.byteLength
      return true
    } catch {
      return false
    }
  },

  async stop(args: { vtt: string | null }): Promise<RecordingResult | null> {
    const active = webRecording
    webRecording = null
    if (!active) return null
    await active.writable.close().catch(() => undefined)
    let vttPath: string | null = null
    if (args?.vtt && args.vtt.trim()) {
      vttPath = active.name.replace(/\.(mp4|webm)$/i, '.vtt')
      offerDownload(vttPath, args.vtt)
    }
    return { path: active.name, bytes: active.bytes, vttPath }
  },

  async cancel(): Promise<void> {
    const active = webRecording
    webRecording = null
    await active?.writable.abort().catch(() => undefined)
  },

  /**
   * The replay buffer, in a browser.
   *
   * The desktop build writes a clip straight into the chosen folder. A page
   * cannot: the File System Access API only hands over a file the person just
   * picked, so saving a clip asks where to put it. That has to happen inside
   * the gesture that asked for the clip, which is why the hotkeys below are
   * handled in the page rather than deferred.
   */
  onSaveClip(fn: (minutes: number) => void) {
    clipSubscribers.add(fn)
    return () => clipSubscribers.delete(fn)
  },
  async clipStart(meta: { className: string; code: string; container: 'mp4' | 'webm' }): Promise<RecordingTarget> {
    if (webClip) throw new Error('A clip is already being saved.')
    const handle = await openTarget(meta, 'clip')
    const writable = await handle.createWritable()
    webClip = { writable, name: handle.name, bytes: 0 }
    return { path: handle.name, folder: '', name: handle.name }
  },
  async clipWrite(chunk: Uint8Array): Promise<boolean> {
    const active = webClip
    if (!active) return false
    try {
      await active.writable.write(chunk)
      active.bytes += chunk.byteLength
      return true
    } catch {
      return false
    }
  },
  async clipStop(): Promise<RecordingResult | null> {
    const active = webClip
    webClip = null
    if (!active) return null
    await active.writable.close().catch(() => undefined)
    return { path: active.name, bytes: active.bytes, vttPath: null }
  },
  async clipCancel() {
    const active = webClip
    webClip = null
    await active?.writable.abort().catch(() => undefined)
  },

  /**
   * Where recordings go.
   *
   * Empty string rather than a friendly phrase when nothing has been chosen:
   * the lobby uses it to decide whether to offer the choice, and "your
   * Downloads folder" reads as a setting when it was really a shrug.
   */
  async folder() {
    const handle = await readDirHandle()
    return handle?.name ?? ''
  },
  async chooseFolder() {
    const pick = directoryPicker()
    if (!pick) return null
    try {
      // `id` keeps Chrome returning to the same place next time it is opened.
      const handle = await pick({ mode: 'readwrite', id: 'bell-recordings' })
      await writeDirHandle(handle)
      return handle.name
    } catch {
      // They closed the dialog. Not an error, and nothing changes.
      return null
    }
  },
  // Nothing to reveal: the page cannot open a Finder window.
  async reveal() {},
}

// Only public settings belong here. Host passwords and LiveKit API secrets
// must never be included in the website or its build environment.
if (isBrowser) {
  const endpoint = import.meta.env.VITE_ZPOT_API_ORIGIN || window.location.origin
  // A static dashboard can render immediately while the free API wakes up.
  // Run once per page load, including when React remounts in development.
  if (endpoint !== window.location.origin && endpoint.startsWith('https://')) {
    void fetch(new URL('/health', endpoint), { cache: 'no-store', credentials: 'omit' })
      .catch(() => undefined)
  }
  document.documentElement.classList.add('browser')

  /**
   * Remembered across visits, not just across the tab.
   *
   * This was sessionStorage, which meant a student who closed the tab had to
   * type their name and email again before every class. The desktop app has
   * never asked twice — it writes profile.json — and a person joining from a
   * browser has not agreed to a worse deal. Same store, same key, so a session
   * already open keeps working.
   *
   * Every access is wrapped: private browsing and locked-down school profiles
   * can make localStorage throw on read, on write, or merely exist and forget
   * everything. None of that is a reason to fail to join a class, so it falls
   * back to memory for the session.
   */
  const remember = (key: string, value: string | null) => {
    try {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    } catch {
      /* Storage refused. The in-memory copy still holds for this session. */
    }
  }

  let profile: Profile | null = null
  try {
    const saved = JSON.parse(
      localStorage.getItem('bell.profile') || sessionStorage.getItem('bell.profile') || 'null',
    )
    if (saved && typeof saved.name === 'string' && typeof saved.email === 'string') profile = saved
  } catch { /* Storage can be disabled in private browsing. */ }

  /**
   * Viewer preferences, which are this person's business rather than the
   * organiser's. Only the caption language qualifies today.
   */
  let captionsLang = ''
  try {
    captionsLang = localStorage.getItem('bell.captionsLang') || ''
  } catch { /* as above */ }

  /**
   * The language this person is most likely speaking, from their browser.
   *
   * The desktop app does not need this: it detects the language of every
   * sentence, so nobody is asked and nobody can be wrong for long. A browser
   * cannot. Chromium's recogniser fixes its language when a session starts and
   * has no notion of working it out, so the web build has to name one up front
   * — and since there is no longer a control for choosing it, naming `en-IN`
   * for everybody would quietly transcribe a Tamil speaker as English-ish
   * syllables with no way for them to correct it.
   *
   * The browser's own language setting is the best guess available without
   * asking. It is only consulted for languages the recogniser is actually
   * offered in, and only when nothing better is known; English India remains
   * the fallback, because that is what these classes are taught in.
   */
  function browserLanguage(): string {
    const supported = ['en-IN', 'en-US', 'ta-IN', 'hi-IN', 'te-IN', 'kn-IN', 'ml-IN', 'mr-IN']
    for (const want of navigator.languages ?? [navigator.language]) {
      const tag = (want ?? '').toLowerCase()
      const exact = supported.find((s) => s.toLowerCase() === tag)
      if (exact) return exact
      // "ta" or "ta-LK" should still reach Tamil.
      const base = tag.split('-')[0]
      const loose = supported.find((s) => s.toLowerCase().startsWith(base + '-'))
      if (loose) return loose
    }
    return ''
  }

  window.bell = {
    platform: 'web',
    async getConfig(): Promise<BellConfig> {
      const url = new URL(endpoint)
      if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        throw new Error('The BELL meeting server needs a secure HTTPS address.')
      }
      return {
        tokenEndpoint: endpoint.replace(/\/$/, ''),
        livekitUrl: '', // The server returns this with each participant token.
        hostKey: '',
        defaultClassName: 'BELL class',
        emailDomain: import.meta.env.VITE_BELL_EMAIL_DOMAIN || '',
        // Same numbers as the desktop build. These two were dead options until
        // the screenShareEncoding fix, and had silently drifted apart.
        // The same two the desktop build offers. They were empty here for as
        // long as the web host screen had no workspace to put them in.
        searchEngines: [
          { id: 'google', label: 'Google', url: 'https://www.google.com/search?q={q}' },
        ],
        workspaceBitrate: 6_000_000, workspaceFps: 30,
        recordingsDir: '',
        captionsLang:
          captionsLang || import.meta.env.VITE_BELL_CAPTIONS_LANG || browserLanguage() || 'en-IN',
        /**
         * Whether anybody has chosen where recordings go.
         *
         * Derived from whether a directory handle is actually stored, rather
         * than kept as a separate flag: the two could disagree, and the one
         * that matters is whether there is somewhere to write.
         */
        recordingsChosenAt: (await readDirHandle()) ? 1 : 0,
      }
    },
    /**
     * The organiser's settings are not the viewer's to change — the server
     * address, the class name and the rest arrive with the page. But the
     * caption language is a personal choice, and refusing to remember it meant
     * a student picked Tamil again every single class.
     *
     * So: that one key is kept, anything else is still refused, and the
     * refusal still says why.
     */
    async saveConfig(patch) {
      const keys = Object.keys(patch)
      const mine = keys.every((key) => key === 'captionsLang')
      if (!mine) throw new Error('Website settings are managed by the organiser.')
      if (typeof patch.captionsLang === 'string') {
        captionsLang = patch.captionsLang
        remember('bell.captionsLang', captionsLang)
      }
      return window.bell.getConfig()
    },
    async getProfile() { return profile },
    async saveProfile(details) {
      profile = { ...details, savedAt: Date.now() }
      remember('bell.profile', JSON.stringify(profile))
      return profile
    },
    async clearProfile() {
      profile = null
      remember('bell.profile', null)
      try { sessionStorage.removeItem('bell.profile') } catch { /* nothing to clear */ }
    },
    // LiveKit requests browser camera/mic access when joining, after a click.
    async requestMediaAccess() { return { camera: 'unknown', microphone: 'unknown', screen: 'unavailable' } },
    async screenPermission() { return 'unavailable' },
    async openScreenSettings() {},
    async openPdf() { return null },
    recording: browserRecording,
    async appInfo() {
      // Injected by Vite from package.json — see vite.config.ts.
      return { version: __BELL_VERSION__, platform: 'web', arch: '', userDataPath: '', isPackaged: false, permissionName: 'your browser', isMac: false }
    },
    // A website updates by being reloaded; there is nothing to download.
    async updateState() { return { status: 'idle' as const } },
    onUpdateState() { return () => undefined },
    installUpdate() { window.location.reload() },
    setFullscreen(value) {
      if (value) document.documentElement.requestFullscreen?.().catch(() => undefined)
      else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined)
    },
    /* A browser has the Web Speech API and needs none of this; the stubs exist
       so the shape is the same and callers never branch on the platform. */
    speech: {
      open: async () => false,
      audio() {},
      close() {},
      on: () => () => undefined,
    },
    /* Likewise: in a browser translate.ts goes straight to Chrome's built-in
       Translator and never reaches this. `prepare` answering false keeps the
       shape honest if anything ever does. */
    translate: {
      prepare: async () => false,
      text: async (text: string) => text,
      on: () => () => undefined,
    },
    quit() { window.location.reload() },
  }
}

applyPlatformClass()

/* ------------------------------------------------------------------ *
 * The host key, remembered between classes
 *
 * The desktop app carries the key in config.json, set once by whoever installs
 * Zpot, so a host never types it. The website cannot do that — a password
 * shipped inside a page is not a password — so it asks. Asking *every* class is
 * the part that is pure friction, so the first successful class stores it and
 * later ones prefill.
 *
 * Be clear about the trade: this is a shared password sitting in one browser
 * profile. Anyone who can open that browser can open a class as host. That is
 * the same bargain the desktop build already makes with config.json, and it is
 * why "Sign out" clears this too — on a shared machine that is the lever.
 *
 * Only ever written after the server has accepted the key, so a typo is not
 * what gets remembered.
 * ------------------------------------------------------------------ */

const HOST_KEY_STORE = 'bell.hostKey'

export function recallHostKey(): string {
  try {
    return localStorage.getItem(HOST_KEY_STORE) ?? ''
  } catch {
    return ''
  }
}

export function rememberHostKey(key: string): void {
  if (!key) return
  try {
    localStorage.setItem(HOST_KEY_STORE, key)
  } catch {
    /* Private browsing, or storage refused. They will type it again. */
  }
}

export function forgetHostKey(): void {
  try {
    localStorage.removeItem(HOST_KEY_STORE)
  } catch {
    /* Nothing to do; the screen is cleared either way. */
  }
}

/** Can this build write a recording at all? Decides whether the button appears. */
export const canRecord = isBrowser ? savePicker() !== null : true

/**
 * Can this build offer a folder to keep recordings in?
 *
 * Gates the first-run folder step. Without the check that step is an
 * un-passable wall in Safari and Firefox, which have no directory picker —
 * the original reason it was desktop-only.
 */
export const canChooseFolder = isBrowser ? directoryPicker() !== null : true
