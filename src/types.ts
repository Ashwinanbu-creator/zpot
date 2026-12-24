export type Role = 'host' | 'joinee'

export type SearchEngine = { id: string; label: string; url: string }

export type BellConfig = {
  livekitUrl: string
  /** Base URL of the token service, with no trailing path. */
  tokenEndpoint: string
  defaultClassName: string
  /**
   * The shared key the token service checks before letting anyone open a class.
   * Configured once by whoever sets the app up rather than typed per class, so a
   * host only ever supplies a meeting code. Without it, anyone holding the app
   * could open classes in the school's name.
   */
  hostKey: string
  /** When set, every email must be on this domain. */
  emailDomain: string
  searchEngines: SearchEngine[]
  workspaceBitrate: number
  workspaceFps: number
  /**
   * Where recordings are written. Empty means "decide on first use", which
   * resolves to Videos/Zpot — portable between a Mac's ~/Movies and a PC's
   * Videos folder, which is why it is not hard-coded here.
   */
  recordingsDir: string
  /** BCP-47 tag the speech recogniser is set to, e.g. `ta-IN`. */
  captionsLang: string
  /**
   * When the person chose where recordings go, as a timestamp. 0 means nobody
   * has ever been asked.
   *
   * A separate key is needed because `recordingsDir` cannot answer the
   * question on its own: empty means "use Videos/Zpot", which is equally true
   * before anyone was asked and after somebody declined. Without this, Zpot
   * would either nag every launch or never ask at all.
   */
  recordingsChosenAt: number
}

/**
 * Where a recording is being written. `folder` is empty in the browser build,
 * which gets a file handle from the person rather than a path it chose.
 */
export type RecordingTarget = { path: string; folder: string; name: string }

/** What a finished recording left behind. `vttPath` is null if nothing was said. */
export type RecordingResult = { path: string; bytes: number; vttPath: string | null }

/**
 * Writing a class to disk.
 *
 * Chunked rather than one buffer at the end: a two-hour class is gigabytes, and
 * holding that in the renderer to write it in one go is how you lose the lot to
 * a crash in the last minute. `write` returns false when the sink has gone
 * away, so the recorder can stop instead of filling memory with chunks nobody
 * is draining.
 */
export type RecordingApi = {
  /** `container` is whichever MediaRecorder accepted, so the file is named honestly. */
  start(meta: { className: string; code: string; container: 'mp4' | 'webm'; kind?: 'meeting' | 'class' }): Promise<RecordingTarget>
  write(chunk: Uint8Array): Promise<boolean>
  stop(args: { vtt: string | null }): Promise<RecordingResult | null>
  cancel(): Promise<void>
  /** Clip hotkeys from the menu. Returns an unsubscribe function. */
  onSaveClip(fn: (minutes: number) => void): () => void
  /**
   * Saving a clip out of the replay buffer. A separate sink from the full
   * recording, because both can be writing at once.
   */
  clipStart(meta: { className: string; code: string; container: 'mp4' | 'webm' }): Promise<RecordingTarget>
  clipWrite(chunk: Uint8Array): Promise<boolean>
  clipStop(): Promise<RecordingResult | null>
  clipCancel(): Promise<void>
  /** Where a recording would land right now: the chosen folder, or Videos/Zpot. */
  folder(): Promise<string>
  /** Returns the chosen folder, or null if the person backed out. */
  chooseFolder(): Promise<string | null>
  reveal(path: string): Promise<void>
  /** Zpot 3 Recordings page. Desktop only. */
  list?(): Promise<{ folder: string; items: RecordingFile[] }>
  /** Moves a recording (and its captions) to the Trash. Desktop only. */
  transcript?(path: string): Promise<string>
  trash?(path: string): Promise<boolean>
}

export type RecordingFile = {
  name: string
  path: string
  url: string
  bytes: number
  modifiedAt: number
  vttUrl: string | null
  clip: boolean
  /** From the file name: a meeting recording, a class recording, or a precorder clip. */
  kind?: 'meeting' | 'class' | 'clip'
}

/** A screen or window offered by Zpot's own share picker. */
export type ShareSource = {
  id: string
  name: string
  kind: 'screen' | 'window'
  thumbnail: string
  icon: string
}

/**
 * What the host is doing, mirrored to everyone over the data channel.
 *
 * Sent by the host and repeated on every join, because data messages are not
 * replayed to someone who arrives later: without the repeat, a person joining
 * during a break would see a live-looking class with a frozen picture.
 */
export type ClassState = {
  paused: boolean
  recording: boolean
  recordedMs: number
  captions: boolean
}

export const IDLE_CLASS_STATE: ClassState = {
  paused: false,
  recording: false,
  recordedMs: 0,
  captions: false,
}

/** A reaction, floating up the side panel for a few seconds. */
export type Reaction = { id: string; emoji: string; from: string; at: number }

/**
 * One line of live caption. `final` is false while the recogniser is still
 * revising the sentence, which the UI dims rather than hides.
 */
export type CaptionLine = {
  id: string
  /**
   * Who said it, by SFU identity rather than display name — two people called
   * Priya must not overwrite each other's half-finished sentence.
   */
  fromIdentity: string
  from: string
  text: string
  final: boolean
  at: number
  /** BCP-47 tag of the language it was spoken in; see CaptionPacket.lang. */
  lang?: string
}

/** Who you are. Captured once, on first launch, and required. */
export type Profile = { name: string; email: string; savedAt: number }

export type MediaAccess = { camera: string; microphone: string; screen: string }
export type OpenedPdf = { path: string; name: string; url: string }
export type OpenedMedia = { name: string; url: string; kind: 'image' | 'video' }

export type UpdateState = {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'
  version?: string
  percent?: number
  message?: string
}

/** What the translator process says back. See electron/translate.ts. */
export type TranslateEvent = { type: 'progress'; fraction: number }

/** What the recogniser process says back. See electron/speech.ts. */
export type SpeechEvent =
  | { type: 'ready' }
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'text'; text: string; final: boolean }
  | { type: 'rtf'; value: number }
  | { type: 'failed'; reason: string; fatal: boolean }

export type BellApi = {
  /** Desktop: fires when the window enters or leaves macOS full screen. */
  onFullscreen?: (fn: (on: boolean) => void) => () => void
  openPanel?: (page: string, section?: string) => void
  loginItem?: { get: () => Promise<boolean>; set: (on: boolean) => Promise<boolean> }
  onSettingsSection?: (fn: (section: string) => void) => () => void
  panelJoin?: (intent: JoinIntent) => void
  onJoinIntent?: (fn: (intent: JoinIntent) => void) => () => void
  notifyStateChanged?: () => void
  onStateChanged?: (fn: () => void) => () => void
  /** `darwin`, `win32`, `linux`, or `web`. Synchronous: the first paint needs it. */
  platform: string
  getConfig(): Promise<BellConfig>
  /** Desktop only: screens and windows for the share picker. */
  shareSources?(): Promise<ShareSource[]>
  /** Desktop only: Google Calendar sign-in, kept in the main process. */
  google?: {
    /** No options: Zpot's built-in client. clientId/clientSecret: an advanced override. */
    connect(opts?: { clientId?: string; clientSecret?: string }): Promise<GoogleToken>
    /** Whether this build carries its own Google client. */
    ready?(): Promise<boolean>
    token(email?: string): Promise<GoogleToken | null>
    disconnect(email?: string): Promise<boolean>
    accounts?(): Promise<string[]>
  }
  /** Desktop only: the next getDisplayMedia resolves to this source. */
  chooseShareSource?(id: string, audio: boolean): Promise<void>
  saveConfig(patch: Partial<BellConfig>): Promise<BellConfig>
  getProfile(): Promise<Profile | null>
  saveProfile(profile: { name: string; email: string }): Promise<Profile>
  /** Signing out: forget who this machine belongs to until somebody says again. */
  clearProfile(): Promise<void>
  requestMediaAccess(): Promise<MediaAccess>
  screenPermission(): Promise<string>
  openScreenSettings(): Promise<void>
  openPdf(): Promise<OpenedPdf | null>
  /** Desktop only: photos and videos for the workspace. */
  openMedia?(): Promise<OpenedMedia[]>
  recording: RecordingApi
  appInfo(): Promise<{
    version: string
    platform: string
    arch: string
    userDataPath: string
    isPackaged: boolean
    /** What macOS calls this app in Privacy & Security: "Zpot", or "Electron" in dev. */
    permissionName: string
    isMac: boolean
  }>
  updateState(): Promise<UpdateState>
  /** Subscribe to update progress. Returns an unsubscribe function. */
  onUpdateState(fn: (state: UpdateState) => void): () => void
  installUpdate(): void
  /**
   * The desktop app's own speech recogniser. Absent in the browser build,
   * which has the Web Speech API instead — see lib/captions.ts.
   */
  speech: {
    open(language: string, mode?: 'speech' | 'film'): Promise<boolean>
    /** With `seq`, the process answers with a numbered 'done' event even when nothing was said. */
    audio(pcm: Float32Array, final: boolean, seq?: number): void
    close(): void
    on(fn: (event: SpeechEvent) => void): () => void
  }
  /**
   * The desktop app's own translator, for the same reason as `speech` above:
   * Chrome's built-in Translator API needs a Google key Electron does not have.
   * See electron/translate.ts.
   */
  translate: {
    prepare(from: string, to: string): Promise<boolean>
    text(text: string, from: string, to: string): Promise<string>
    on(fn: (event: TranslateEvent) => void): () => void
  }
  setFullscreen(value: boolean): void
  /**
   * Name the workspace tab whose audio should be captured.
   *
   * With one webview the main process could simply keep the last one that
   * attached. With a strip of them it cannot guess, and guessing wrong means
   * recording the sound of a tab nobody is looking at.
   */
  /** Desktop only: a capture id for one workspace tab's sound. */
  workspaceAudioSource?(webContentsId: number): Promise<string | null>
  quit(): void
}

export type ChatAttachment = {
  /** LiveKit byte-stream id; also ties the file to its chat row. */
  id: string
  name: string
  mimeType: string
  size: number
  kind: 'image' | 'file'
  /** Local object URL. Never sent over the wire. */
  url?: string
}

export type ChatMessage = {
  id: string
  from: string
  fromIdentity: string
  role: Role
  text: string
  attachment?: ChatAttachment
  at: number
  system?: boolean
  /**
   * Set once somebody took the message down. Local state, never on the wire.
   *
   * The row stays as a tombstone rather than vanishing, because a broadcast
   * delete cannot promise erasure: it edits the copy held by clients that are
   * connected and hear the packet, and nothing else. A row that disappeared
   * would claim more than that.
   */
  /**
   * Who took it down.
   *
   * 'admin' is separate from 'host' so the placeholder can say which, rather
   * than crediting a deletion to the host that the host did not make.
   */
  deletedBy?: 'sender' | 'host' | 'admin'
  /**
   * Emoji stuck to this message -> the identities that put them there.
   *
   * Identities and not a count, because the chip has to know whether *you*
   * reacted, because a bare counter can be walked up by a redelivered packet,
   * and because the hover title wants names.
   */
  reactions?: Record<string, string[]>
}

/** A person as the UI sees them. `email` is only ever populated for the host. */
export type PersonView = {
  identity: string
  name: string
  email?: string
  role: Role
  isLocal: boolean
  micOn: boolean
  camOn: boolean
  speaking: boolean
  audioLevel: number
  /** When they last held the floor. Decides who gets a live tile in a big class. */
  lastSpokeAt: number
  /**
   * They have asked not to be shown to the other students.
   *
   * Everyone's client honours it except the host's. See SelfHidePacket for what
   * this does and does not guarantee.
   */
  selfHidden: boolean
  /**
   * Whether the SFU will accept a microphone track from them at all.
   *
   * False only when a moderator has muted them, which is a different thing
   * from `micOn` — somebody who muted themselves still has permission. The
   * host's button has to key off this one, or "Unmute" is offered for a person
   * nobody muted and does nothing anybody can hear.
   */
  micAllowed: boolean
  /**
   * When they put their hand up, or 0 if it is down.
   *
   * A timestamp rather than a flag so the host can call on people in the order
   * they asked. Carries no authority of its own — a raised hand changes nothing
   * about what anybody may publish; it is a message, and the teacher decides.
   */
  handRaisedAt: number
  /**
   * The host made them an admin: they can mute and remove others.
   *
   * A flag on a joinee rather than a third Role, so every host-versus-everyone
   * check in the app keeps working unchanged. Read from LiveKit attributes,
   * which only the token service can write — a client cannot award it to
   * itself.
   */
  admin: boolean
}

/** One row of the host-only roster returned by the token service. */
export type RosterEntry = {
  identity: string
  name: string
  email: string
  role: Role
  joinedAt: number
}

/** What the lobby asks for. The server decides what it actually gets. */
export type JoinIntent =
  /**
   * `hostKey` comes from config, so the lobby normally leaves it out. `code`
   * lets a host ask for a particular meeting code — useful when the code has
   * already gone out on a timetable — and the server answers 409 if it is taken.
   */
  | { kind: 'host'; className: string; hostKey?: string; code?: string; mode?: SessionMode }
  | { kind: 'joinee'; code: string }

/** Zpot 3 session kinds: an ordinary meeting, a class (Zpot's original), a watch party. */
export type SessionMode = 'meeting' | 'class' | 'watch'

/** What the token service hands back for either flow. */
export type MeetingSession = {
  code: string
  room: string
  className: string
  token: string
  identity: string
  url: string
  role: Role
  /** Absent from a 2.x server, which only knows classes. */
  mode?: SessionMode
  /** Host only, returned once at creation: authorises roster reads for this class. */
  hostSecret?: string
}

declare global {
  /** Zpot's version, replaced at build time by Vite. See vite.config.ts. */
  const __BELL_VERSION__: string

  interface Window {
    bell: BellApi
  }
}

/** The subset of Electron's <webview> element we actually call. */
export interface WebviewTag extends HTMLElement {
  src: string
  loadURL(url: string): Promise<void>
  getURL(): string
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  canGoBack(): boolean
  canGoForward(): boolean
  getTitle(): string
  /** Identifies this guest to the main process — see workspaceAudioSource. */
  getWebContentsId(): number
  isLoading(): boolean
  setZoomFactor(factor: number): void
  getZoomFactor(): number
  openDevTools(): void
}

export type GoogleToken = { accessToken: string; expiresIn: number; email?: string }
