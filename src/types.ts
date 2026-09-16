export type Role = 'host' | 'joinee'

export type SearchEngine = { id: string; label: string; url: string }

export type BellConfig = {
  livekitUrl: string
  /** Base URL of the token service, with no trailing path. */
  tokenEndpoint: string
  defaultClassName: string
  /** When set, every email must be on this domain. */
  emailDomain: string
  searchEngines: SearchEngine[]
  workspaceBitrate: number
  workspaceFps: number
}

/** Who you are. Captured once, on first launch, and required. */
export type Profile = { name: string; email: string; savedAt: number }

export type MediaAccess = { camera: string; microphone: string; screen: string }
export type OpenedPdf = { path: string; name: string; url: string }

export type BellApi = {
  getConfig(): Promise<BellConfig>
  saveConfig(patch: Partial<BellConfig>): Promise<BellConfig>
  getProfile(): Promise<Profile | null>
  saveProfile(profile: { name: string; email: string }): Promise<Profile>
  requestMediaAccess(): Promise<MediaAccess>
  screenPermission(): Promise<string>
  openScreenSettings(): Promise<void>
  openPdf(): Promise<OpenedPdf | null>
  appInfo(): Promise<{
    version: string
    platform: string
    arch: string
    userDataPath: string
    isPackaged: boolean
    /** What macOS calls this app in Privacy & Security: "Bell", or "Electron" in dev. */
    permissionName: string
  }>
  setFullscreen(value: boolean): void
  quit(): void
}

export type ChatMessage = {
  id: string
  from: string
  fromIdentity: string
  role: Role
  text: string
  at: number
  system?: boolean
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
  | { kind: 'host'; className: string; hostKey: string }
  | { kind: 'joinee'; code: string }

/** What the token service hands back for either flow. */
export type MeetingSession = {
  code: string
  room: string
  className: string
  token: string
  identity: string
  url: string
  role: Role
  /** Host only, returned once at creation: authorises roster reads for this class. */
  hostSecret?: string
}

declare global {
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
  isLoading(): boolean
  setZoomFactor(factor: number): void
  getZoomFactor(): number
  openDevTools(): void
}
