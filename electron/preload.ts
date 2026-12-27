import { contextBridge, ipcRenderer } from 'electron'

export type SearchEngine = { id: string; label: string; url: string }

export type BellConfig = {
  livekitUrl: string
  tokenEndpoint: string
  defaultClassName: string
  hostKey: string
  emailDomain: string
  searchEngines: SearchEngine[]
  workspaceBitrate: number
  workspaceFps: number
  recordingsDir: string
  captionsLang: string
  recordingsChosenAt: number
}

export type Profile = { name: string; email: string; savedAt: number }

export type MediaAccess = {
  camera: string
  microphone: string
  screen: string
}

export type OpenedPdf = { path: string; name: string; url: string }
export type OpenedMedia = { name: string; url: string; kind: 'image' | 'video' }

export type RecordingTarget = { path: string; folder: string; name: string }
export type RecordingResult = { path: string; bytes: number; vttPath: string | null }

export type UpdateState = {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'
  version?: string
  percent?: number
  message?: string
}

const api = {
  // Synchronous, unlike appInfo(): the layout needs to know which platform it is
  // on during the first render, and an await there would flash a Mac-shaped
  // title bar on Windows before correcting itself.
  platform: process.platform,

  getConfig: (): Promise<BellConfig> => ipcRenderer.invoke('bell:get-config'),
  /** Opens the Zpot login page in its own window; resolves with a one-time code. */
  signIn: (url: string): Promise<string> => ipcRenderer.invoke('zpot:sign-in', url),
  signOut: (): Promise<void> => ipcRenderer.invoke('zpot:sign-out'),
  shareSources: () => ipcRenderer.invoke('bell:share-sources'),
  google: {
    connect: (opts?: { clientId?: string; clientSecret?: string }) => ipcRenderer.invoke('bell:google-connect', opts ?? {}),
    ready: (): Promise<boolean> => ipcRenderer.invoke('bell:google-ready'),
    token: (email?: string) => ipcRenderer.invoke('bell:google-token', email),
    disconnect: (email?: string) => ipcRenderer.invoke('bell:google-disconnect', email),
    accounts: (): Promise<string[]> => ipcRenderer.invoke('bell:google-accounts'),
  },
  chooseShareSource: (id: string, audio: boolean): Promise<void> =>
    ipcRenderer.invoke('bell:choose-share-source', id, audio),
  saveConfig: (patch: Partial<BellConfig>): Promise<BellConfig> =>
    ipcRenderer.invoke('bell:save-config', patch),

  getProfile: (): Promise<Profile | null> => ipcRenderer.invoke('bell:get-profile'),
  saveProfile: (profile: { name: string; email: string }): Promise<Profile> =>
    ipcRenderer.invoke('bell:save-profile', profile),
  clearProfile: (): Promise<void> => ipcRenderer.invoke('bell:clear-profile'),

  requestMediaAccess: (): Promise<MediaAccess> => ipcRenderer.invoke('bell:request-media-access'),
  screenPermission: (): Promise<string> => ipcRenderer.invoke('bell:screen-permission'),
  openScreenSettings: (): Promise<void> => ipcRenderer.invoke('bell:open-screen-settings'),

  openPdf: (): Promise<OpenedPdf | null> => ipcRenderer.invoke('bell:open-pdf'),
  /** Photos and videos for the workspace; empty when the picker is cancelled. */
  openMedia: (): Promise<OpenedMedia[]> => ipcRenderer.invoke('bell:open-media'),

  /**
   * Recording lives on the main side because the renderer must never hold the
   * file. Chunks go over as they are produced and are appended immediately.
   */
  recording: {
    start: (meta: { className: string; code: string; container: 'mp4' | 'webm'; kind?: 'meeting' | 'class' }): Promise<RecordingTarget> =>
      ipcRenderer.invoke('bell:recording-start', meta),
    write: (chunk: Uint8Array): Promise<boolean> =>
      ipcRenderer.invoke('bell:recording-write', chunk),
    stop: (args: { vtt: string | null }): Promise<RecordingResult | null> =>
      ipcRenderer.invoke('bell:recording-stop', args),
    cancel: (): Promise<void> => ipcRenderer.invoke('bell:recording-cancel'),
    /**
     * The clip hotkeys, arriving from the menu in the main process.
     *
     * Returns an unsubscribe function, like onUpdateState: a renderer that
     * remounts must not stack listeners, or one keypress saves four clips.
     */
    onSaveClip: (fn: (minutes: number) => void) => {
      const handler = (_e: unknown, minutes: number) => fn(minutes)
      ipcRenderer.on('bell:save-clip', handler)
      return () => ipcRenderer.removeListener('bell:save-clip', handler)
    },

    clipStart: (meta: {
      className: string
      code: string
      container: 'mp4' | 'webm'
    }): Promise<RecordingTarget> => ipcRenderer.invoke('bell:clip-start', meta),
    clipWrite: (chunk: Uint8Array): Promise<boolean> =>
      ipcRenderer.invoke('bell:clip-write', chunk),
    clipStop: (): Promise<RecordingResult | null> => ipcRenderer.invoke('bell:clip-stop'),
    clipCancel: (): Promise<void> => ipcRenderer.invoke('bell:clip-cancel'),

    folder: (): Promise<string> => ipcRenderer.invoke('bell:recording-folder'),
    chooseFolder: (): Promise<string | null> =>
      ipcRenderer.invoke('bell:recording-choose-folder'),
    reveal: (target: string): Promise<void> => ipcRenderer.invoke('bell:reveal', target),
    list: () => ipcRenderer.invoke('bell:recordings-list'),
    transcript: (target: string) => ipcRenderer.invoke('bell:recording-transcript', target),
    trash: (target: string): Promise<boolean> => ipcRenderer.invoke('bell:recording-trash', target),
  },

  appInfo: (): Promise<{
    version: string
    platform: string
    arch: string
    userDataPath: string
    isPackaged: boolean
    permissionName: string
    isMac: boolean
  }> => ipcRenderer.invoke('bell:app-info'),

  updateState: (): Promise<UpdateState> => ipcRenderer.invoke('bell:update-state'),
  /** Bell 3: open Calendar/Tasks/Notes/Recordings/Settings in their own window. */
  loginItem: {
    get: (): Promise<boolean> => ipcRenderer.invoke('bell:login-item-get'),
    set: (on: boolean): Promise<boolean> => ipcRenderer.invoke('bell:login-item-set', on),
  },
  openPanel: (page: string, section?: string) => ipcRenderer.send('bell:open-panel', page, section),
  onSettingsSection: (fn: (section: string) => void) => {
    const handler = (_e: unknown, section: string) => fn(section)
    ipcRenderer.on('bell:settings-section', handler)
    return () => ipcRenderer.removeListener('bell:settings-section', handler)
  },
  /** From a panel window: start or join in the main window. */
  panelJoin: (intent: unknown) => ipcRenderer.send('bell:panel-join', intent),
  onJoinIntent: (fn: (intent: unknown) => void) => {
    const handler = (_e: unknown, intent: unknown) => fn(intent)
    ipcRenderer.on('bell:join-intent', handler)
    return () => ipcRenderer.removeListener('bell:join-intent', handler)
  },
  /** Profile, folder or config changed here; other windows re-read. */
  notifyStateChanged: () => ipcRenderer.send('bell:state-changed'),
  onStateChanged: (fn: () => void) => {
    const handler = () => fn()
    ipcRenderer.on('bell:state-changed', handler)
    return () => ipcRenderer.removeListener('bell:state-changed', handler)
  },
  onFullscreen: (fn: (on: boolean) => void) => {
    const handler = (_e: unknown, on: boolean) => fn(on)
    ipcRenderer.on('bell:fullscreen', handler)
    return () => ipcRenderer.removeListener('bell:fullscreen', handler)
  },
  onUpdateState: (fn: (state: UpdateState) => void) => {
    const handler = (_e: unknown, state: UpdateState) => fn(state)
    ipcRenderer.on('bell:update-state', handler)
    return () => ipcRenderer.removeListener('bell:update-state', handler)
  },
  installUpdate: () => ipcRenderer.send('bell:install-update'),

  /**
   * Live subtitles, recognised on this machine.
   *
   * Only the desktop app has this. A browser has the Web Speech API; Electron
   * has no key for the service behind it, so Bell carries its own Whisper
   * instead — see speech.ts. The shape is deliberately small: open a session,
   * push audio at it, listen for text.
   */
  speech: {
    open: (language: string, mode: 'speech' | 'film' = 'speech'): Promise<boolean> =>
      ipcRenderer.invoke('bell:speech-open', language, mode),
    /** 16 kHz mono float32. `final` marks the end of an utterance. */
    audio: (pcm: Float32Array, final: boolean, seq?: number) =>
      ipcRenderer.send('bell:speech-audio', pcm, final, seq),
    close: () => ipcRenderer.send('bell:speech-close'),
    on: (fn: (event: unknown) => void) => {
      const handler = (_e: unknown, message: unknown) => fn(message)
      ipcRenderer.on('bell:speech-event', handler)
      return () => ipcRenderer.removeListener('bell:speech-event', handler)
    },
  },

  /**
   * Translation, also on this machine.
   *
   * Chrome has a built-in Translator API and Electron does not — it is one of
   * the Google-keyed components the open-source build cannot fetch, the same
   * wall the Web Speech API runs into above. So the desktop app carries its own
   * translation model, and this is the bridge to it.
   *
   * Request and response rather than a stream: a sentence goes in, its
   * translation comes back, and the caller waits. `prepare` exists so the model
   * can be fetched while somebody is choosing a language rather than in the
   * middle of the first sentence they miss.
   */
  translate: {
    /** Fetch and load whatever this pair needs. Resolves when it can translate. */
    prepare: (from: string, to: string): Promise<boolean> =>
      ipcRenderer.invoke('bell:translate-prepare', from, to),
    text: (text: string, from: string, to: string): Promise<string> =>
      ipcRenderer.invoke('bell:translate-text', text, from, to),
    /** Download progress, 0..1, while a model is being fetched. */
    on: (fn: (event: unknown) => void) => {
      const handler = (_e: unknown, message: unknown) => fn(message)
      ipcRenderer.on('bell:translate-event', handler)
      return () => ipcRenderer.removeListener('bell:translate-event', handler)
    },
  },

  setFullscreen: (value: boolean) => ipcRenderer.send('bell:set-fullscreen', value),
  /** A capture id for one workspace tab's sound, or null. */
  workspaceAudioSource: (webContentsId: number): Promise<string | null> =>
    ipcRenderer.invoke('bell:workspace-audio-source', webContentsId),
  quit: () => ipcRenderer.send('bell:quit'),
}

contextBridge.exposeInMainWorld('bell', api)

export type BellApi = typeof api
