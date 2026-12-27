import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  safeStorage,
  session,
  screen as electronScreen,
  shell,
  systemPreferences,
  utilityProcess,
  type UtilityProcess,
} from 'electron'
import { autoUpdater } from 'electron-updater'
import { createMacUpdater } from './mac-update'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import http from 'node:http'
import crypto from 'node:crypto'

/** What electron/translate.ts sends back. See askTranslator below. */
type TranslateOut =
  | { type: 'progress'; fraction: number }
  | { type: 'ok'; id: number; text: string }
  | { type: 'failed'; id: number; message: string }

const isDev = !app.isPackaged

/* ------------------------------------------------------------------ *
 * Trust boundary
 *
 * Zpot's renderer can reach powerful things through window.bell: the saved
 * config and host key, Google Calendar tokens, screen sources chosen without a
 * system picker, the recordings folder. That API is only safe while the page
 * calling it is Zpot's own. Three rules keep it that way:
 *
 *  1. Zpot's windows never navigate away from Zpot's own page (lockNavigation).
 *  2. Every IPC message is checked to come from Zpot's own page in a Zpot
 *     window — never a <webview> guest or anything else (trustedSender).
 *  3. <webview>s are forced to safe settings in the main process, whatever
 *     the page asked for (will-attach-webview in createWindow).
 * ------------------------------------------------------------------ */

const APP_PAGE_FILE = pathToFileURL(path.join(__dirname, '../dist/index.html')).href
const DEV_ORIGIN = 'http://localhost:5173'

/** Is this URL Zpot's own page (any hash/query), and nothing else? */
function isAppPage(url: string | undefined): boolean {
  if (!url) return false
  if (isDev) return url === DEV_ORIGIN || url.startsWith(DEV_ORIGIN + '/') || url.startsWith(DEV_ORIGIN + '#') || url.startsWith(DEV_ORIGIN + '?')
  const bare = url.split('#')[0].split('?')[0]
  return bare === APP_PAGE_FILE
}

function trustedSender(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  if (e.sender.getType() !== 'window') return false
  return isAppPage(e.senderFrame?.url)
}

/**
 * Wrap ipcMain once, before any handler is registered, so no handler can be
 * added without the check — including ones written later.
 */
{
  const handle = ipcMain.handle.bind(ipcMain)
  const on = ipcMain.on.bind(ipcMain)
  ipcMain.handle = ((channel: string, listener: (e: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) =>
    handle(channel, (e, ...args) => {
      if (!trustedSender(e)) {
        console.warn(`[bell] refused IPC "${channel}" from ${e.senderFrame?.url ?? 'unknown'}`)
        throw new Error('Not allowed')
      }
      return listener(e, ...args)
    })) as typeof ipcMain.handle
  ipcMain.on = ((channel: string, listener: (e: Electron.IpcMainEvent, ...args: any[]) => void) =>
    on(channel, (e, ...args) => {
      if (!trustedSender(e)) {
        console.warn(`[bell] refused IPC "${channel}" from ${e.senderFrame?.url ?? 'unknown'}`)
        e.returnValue = undefined
        return
      }
      listener(e, ...args)
    })) as typeof ipcMain.on
}

/** Only web links leave the app; never file:, smb:, custom schemes or app launchers. */
function openExternalSafely(url: string) {
  if (/^(https?:|mailto:)/i.test(url)) void shell.openExternal(url)
}

/** A Zpot window may reload itself and change its #hash; it may not go anywhere else. */
function lockNavigation(wc: Electron.WebContents) {
  const guard = (e: Electron.Event, url: string) => {
    if (isAppPage(url)) return
    e.preventDefault()
    // A link someone clicked still deserves to open — in the real browser.
    openExternalSafely(url)
  }
  wc.on('will-navigate', guard)
  wc.on('will-redirect', guard)
}

app.on('web-contents-created', (_e, wc) => {
  // Zpot's own windows and popups. <webview> guests browse the web by design
  // and are confined by will-attach-webview and their own partition instead.
  if (wc.getType() === 'window') lockNavigation(wc)
})
let win: BrowserWindow | null = null
/** A screen or window picked in Bell's own share picker, for the next getDisplayMedia only. */
let pendingShareSource: { id: string; audio: boolean } | null = null
/**
 * Every workspace tab that is currently attached, by webContents id.
 *
 * Only these may have their sound captured; see `bell:workspace-audio-source`.
 */
const workspaceGuests = new Map<number, Electron.WebContents>()

/* ------------------------------------------------------------------ *
 * Config
 *
 * Resolution order (first hit wins):
 *   1. environment variables (BELL_LIVEKIT_URL / BELL_TOKEN_ENDPOINT)
 *   2. ~/Library/Application Support/Bell/config.json   <- ship this to users
 *   3. bundled defaults below
 * ------------------------------------------------------------------ */

type BellConfig = {
  livekitUrl: string
  tokenEndpoint: string
  defaultClassName: string
  /**
   * The shared key the token service checks before letting anyone open a class.
   * Configured once by whoever sets the app up rather than typed per class, so
   * the host only ever supplies a meeting code.
   */
  hostKey: string
  /** Optional: force everyone's email onto one domain, e.g. "zohocorp.com". */
  emailDomain: string
  searchEngines: { id: string; label: string; url: string }[]
  workspaceBitrate: number
  workspaceFps: number
  /** Empty means "decide on first use": Videos/Bell. See recordingsFolder(). */
  recordingsDir: string
  /** BCP-47 tag the speech recogniser starts in. */
  captionsLang: string
  /** When the folder was chosen; 0 means never asked. See the first-run gate. */
  recordingsChosenAt: number
}

const BUILT_IN_CONFIG: BellConfig = {
  livekitUrl: 'ws://localhost:7880',
  // Base URL of the Bell token service; the app appends /meetings, /join, etc.
  tokenEndpoint: 'http://localhost:8787',
  defaultClassName: 'Booking reading class',
  // Never ship a host password in the app. Local development supplies
  // `letmein` through the dev command; an online host enters the real key.
  hostKey: '',
  emailDomain: '',
  // {q} is replaced with the URL-encoded query.
  searchEngines: [
    { id: 'google', label: 'Google', url: 'https://www.google.com/search?q={q}' },
  ],
  /**
   * 6 Mbps for the shared workspace.
   *
   * Roughly 1.2x LiveKit's own tested 1080p30 screen preset, and the number
   * that makes scrolled text hold together: at the old 2.5 Mbps ceiling every
   * macroblock in a full-page scroll changed at once and the encoder had no
   * choice but to blur. With the 720p middle rung, a host who cannot sustain
   * this degrades to 720p instead of dropping the class to 360p. Total uplink
   * with all three layers is about 7.9 Mbps.
   */
  workspaceBitrate: 6_000_000,
  workspaceFps: 30,
  // Resolved against app.getPath('videos') on first use, so this stays portable
  // between a Mac's ~/Movies and a PC's Videos folder.
  recordingsDir: '',
  /**
   * Let Whisper work out what is being spoken.
   *
   * Naming a language here only helps when it is the right one. Told to expect
   * English, the model renders a Tamil sentence as English-ish syllables; told
   * to expect Tamil, it does the same to English. These classes move between
   * the two inside an hour, and per-utterance detection was measurably better
   * in both directions — a test sentence came back word-perfect on auto and as
   * three unrelated syllables when a language was forced.
   */
  captionsLang: 'auto',
  recordingsChosenAt: 0,
}

/**
 * Settings baked into the build, from the "bell" block in package.json.
 *
 * This is what makes handing the .dmg to forty-five people practical: the
 * server address travels inside the app, so nobody has to run a setup script on
 * their own Mac before Bell works. `scripts/set-server.sh` writes that block.
 * A per-Mac config.json still overrides it, for the one machine that needs to
 * point somewhere else.
 */
function bakedConfig(): Partial<BellConfig> {
  try {
    // dist-electron/main.js -> the app's package.json, in dev and inside the asar.
    const pkg = require('../package.json') as { bell?: Partial<BellConfig> }
    return pkg.bell ?? {}
  } catch {
    return {}
  }
}

const DEFAULT_CONFIG: BellConfig = { ...BUILT_IN_CONFIG, ...bakedConfig() }

/**
 * Always ~/Library/Application Support/Bell/config.json, deliberately *not*
 * derived from userData — BELL_MULTI (below) moves userData so two copies can
 * run side by side, and both must still read the one config the admin wrote.
 */
function bellDir() {
  return path.join(app.getPath('appData'), 'Bell')
}

function userConfigPath() {
  return path.join(bellDir(), 'config.json')
}

/* ------------------------------------------------------------------ *
 * Profile
 *
 * Name and email are mandatory and captured once, then reused for every
 * meeting. Stored next to config.json rather than in the renderer's
 * localStorage: this is identity, it must survive a cache clear, and the
 * renderer should not be the thing that owns it.
 * ------------------------------------------------------------------ */

type Profile = { name: string; email: string; savedAt: number }

function profilePath() {
  // A side-by-side test copy (BELL_MULTI) keeps its own identity in its own
  // userData; writing the shared one would rename the real user of this Mac.
  if (process.env.BELL_MULTI === '1') return path.join(app.getPath('userData'), 'profile.json')
  return path.join(bellDir(), 'profile.json')
}

function loadProfile(): Profile | null {
  try {
    const p = profilePath()
    if (!fs.existsSync(p)) return null
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<Profile>
    if (!parsed.name || !parsed.email) return null
    return { name: parsed.name, email: parsed.email, savedAt: parsed.savedAt ?? 0 }
  } catch (err) {
    console.error('[bell] could not read profile.json:', err)
    return null
  }
}

/** Signing out: forget who this Mac belongs to until somebody says again. */
function clearProfile() {
  try {
    fs.rmSync(profilePath(), { force: true })
  } catch (err) {
    console.error('[bell] could not remove profile.json:', err)
  }
}

function saveProfile(profile: { name: string; email: string }): Profile {
  const next: Profile = {
    name: String(profile.name || '').trim().slice(0, 48),
    email: String(profile.email || '').trim().toLowerCase().slice(0, 254),
    savedAt: Date.now(),
  }
  fs.mkdirSync(path.dirname(profilePath()), { recursive: true })
  fs.writeFileSync(profilePath(), JSON.stringify(next, null, 2), 'utf8')
  return next
}

/** Tolerate a trailing slash, or a trailing /token from an older config file. */
function tidyEndpoint(url: string): string {
  return url.replace(/\/+$/, '').replace(/\/token$/, '')
}

/**
 * The settings as they are actually stored: the build's defaults with
 * config.json on top, and **no BELL_* environment override applied**.
 *
 * That omission is the whole point of this function existing separately from
 * `loadConfig`. Every place that writes config.json back has to start from
 * this, because a save merges its patch onto a base — and if the base carries
 * an environment override, the override stops being a per-run thing and becomes
 * the user's permanent setting.
 *
 * It is not hypothetical. A development run with
 * `BELL_TOKEN_ENDPOINT=http://localhost:8787`, plus one unrelated click that
 * happened to save a caption language, wrote localhost into a real install's
 * config.json. Every later launch — with no environment variable in sight —
 * read it back and refused to start a class, pointing at a server that existed
 * only on the tester's Mac.
 */
function storedConfig(): BellConfig {
  let fromDisk: Partial<BellConfig> = {}
  try {
    const p = userConfigPath()
    if (fs.existsSync(p)) fromDisk = JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch (err) {
    console.error('[bell] could not read config.json:', err)
  }
  const merged: BellConfig = { ...DEFAULT_CONFIG, ...fromDisk }
  const baked = bakedConfig()
  // Older Bell installs may have written the original development defaults to
  // config.json. Once an online endpoint is baked into a release, do not let
  // those two exact legacy localhost values strand the desktop app on a server
  // that exists only on the user's own Mac.
  if (
    ((fromDisk.tokenEndpoint === 'http://localhost:8787' && fromDisk.livekitUrl === 'ws://localhost:7880') ||
      fromDisk.tokenEndpoint?.startsWith('https://bell-50046116829.development.catalystappsail.in') ||
      fromDisk.tokenEndpoint?.startsWith('https://zpot-42g4.onrender.com')) &&
    baked.tokenEndpoint && baked.livekitUrl
  ) {
    merged.tokenEndpoint = baked.tokenEndpoint
    merged.livekitUrl = baked.livekitUrl
  }
  // An administrator who baked a folder into the build, or wrote one into
  // config.json by hand, has already answered the question — do not ask them.
  if (merged.recordingsDir && !merged.recordingsChosenAt) merged.recordingsChosenAt = 1
  merged.tokenEndpoint = tidyEndpoint(merged.tokenEndpoint)
  return merged
}

/**
 * What this run should use: the stored config with any BELL_* override on top.
 *
 * Read from this everywhere; never write it back. The overrides exist so a
 * developer can point one launch somewhere else without touching the settings
 * of the person whose Mac it is, and they last exactly as long as the process.
 * `saveConfig` starts from `storedConfig()` for that reason.
 */
function loadConfig(): BellConfig {
  const merged = storedConfig()
  if (process.env.BELL_LIVEKIT_URL) merged.livekitUrl = process.env.BELL_LIVEKIT_URL
  if (process.env.BELL_TOKEN_ENDPOINT) merged.tokenEndpoint = process.env.BELL_TOKEN_ENDPOINT
  if (process.env.BELL_CLASS_NAME) merged.defaultClassName = process.env.BELL_CLASS_NAME
  if (process.env.BELL_HOST_KEY) merged.hostKey = process.env.BELL_HOST_KEY
  if (process.env.BELL_EMAIL_DOMAIN) merged.emailDomain = process.env.BELL_EMAIL_DOMAIN
  merged.tokenEndpoint = tidyEndpoint(merged.tokenEndpoint)
  return merged
}

/* ------------------------------------------------------------------ *
 * Chromium switches
 * ------------------------------------------------------------------ */

// Bell is a video app; prefer the discrete GPU on Macs that have one, and keep
// the media keys with the system rather than swallowing them.
app.commandLine.appendSwitch('force_high_performance_gpu')
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling')
/**
 * Recorded classes are .mp4 files, and this is what guarantees the muxer is
 * there to make one.
 *
 * Chromium's MediaRecorder MP4 support sits behind this feature. It is on by
 * default in the Chromium this Electron carries, but "on by default" is a
 * thing that changes between versions, and the fallback if it were ever off is
 * a WebM file — correct, but not what was asked for. Asking explicitly costs
 * nothing and removes the doubt.
 */
app.commandLine.appendSwitch('enable-features', 'MediaRecorderEnableMp4Muxer')

/* ------------------------------------------------------------------ *
 * Window
 * ------------------------------------------------------------------ */

// Google (and most sites) refuse to render for a UA containing "Electron".
const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'

const IS_MAC = process.platform === 'darwin'

/**
 * Bell draws its own title bar, on both platforms, for the same reason: the
 * window is a dark meeting shell and a light native caption strip across the
 * top of it looks like a rendering fault.
 *
 * The two OSes get there differently. macOS keeps its traffic lights and we
 * inset them into our bar. Windows has no equivalent inset, so we ask Chromium
 * to draw the minimise/maximise/close buttons over our bar in our own colours —
 * `titleBarOverlay`. Going frameless instead would mean reimplementing window
 * snapping, restore-on-double-click and the system menu by hand, which is a lot
 * of window manager to owe a meeting app.
 */
function titleBarOptions() {
  if (IS_MAC) {
    return {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 16, y: 18 },
    }
  }
  return {
    titleBarStyle: 'hidden' as const,
    titleBarOverlay: {
      color: '#1d222d',
      symbolColor: '#eef0f4',
      // Matches the .topbar row in styles.css; a mismatch leaves the buttons
      // floating over the meeting instead of sitting in the bar.
      height: 52,
    },
  }
}

/** One native window per page. Opening the same page again focuses it. */
const PANEL_PAGES = ['calendar', 'tasks', 'notes', 'recordings', 'settings', 'profile'] as const
type PanelPage = (typeof PANEL_PAGES)[number]
const PANEL_TITLES: Record<PanelPage, string> = {
  calendar: 'Calendar',
  tasks: 'Tasks',
  notes: 'Notes',
  recordings: 'Recordings',
  settings: 'Settings',
  profile: 'Profile',
}
const panels = new Map<PanelPage, BrowserWindow>()

function openPanel(page: PanelPage, section?: string) {
  const sec = section && /^[a-z]{2,20}$/.test(section) ? section : ''
  const open = panels.get(page)
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore()
    open.focus()
    if (sec) open.webContents.send('bell:settings-section', sec)
    return
  }
  const sizes: Record<PanelPage, [number, number]> = {
    calendar: [1180, 820],
    tasks: [900, 760],
    notes: [1100, 780],
    recordings: [1100, 780],
    settings: [940, 680],
    profile: [720, 780],
  }
  const independent = page !== 'settings' && page !== 'profile'
  const mainWindow = win && !win.isDestroyed() ? win : undefined
  const mainBounds = mainWindow?.getBounds()
  const display = mainBounds ? electronScreen.getDisplayMatching(mainBounds) : electronScreen.getPrimaryDisplay()
  const parent = independent ? undefined : mainWindow
  const area = parent?.getBounds() ?? display.workArea
  const width = Math.min(sizes[page][0], Math.max(640, area.width - 80))
  const height = Math.min(sizes[page][1], Math.max(520, area.height - 80))
  const panel = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    minWidth: 640,
    minHeight: 520,
    parent,
    fullscreenable: independent,
    minimizable: independent,
    maximizable: true,
    show: false,
    title: `Zpot — ${PANEL_TITLES[page]}`,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141518' : '#f6f7f9',
    ...titleBarOptions(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // the preload only uses contextBridge + ipcRenderer, which the sandbox allows
    },
  })
  panels.set(page, panel)
  panel.once('ready-to-show', () => panel.show())
  panel.on('enter-full-screen', () => panel.webContents.send('bell:fullscreen', true))
  panel.on('leave-full-screen', () => panel.webContents.send('bell:fullscreen', false))
  panel.on('closed', () => panels.delete(page))
  panel.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })
  const hash = `panel=${page}${sec ? `&section=${sec}` : ''}`
  if (isDev) void panel.loadURL(`http://localhost:5173/#${hash}`)
  else void panel.loadFile(path.join(__dirname, '../dist/index.html'), { hash })
}

function registerPanelIpc() {
  ipcMain.handle('bell:login-item-get', () => app.getLoginItemSettings().openAtLogin)
  ipcMain.handle('bell:login-item-set', (_e, on: boolean) => {
    app.setLoginItemSettings({ openAtLogin: !!on })
    return app.getLoginItemSettings().openAtLogin
  })
  ipcMain.on('bell:open-panel', (_e, page: string, section?: string) => {
    if ((PANEL_PAGES as readonly string[]).includes(page)) openPanel(page as PanelPage, typeof section === 'string' ? section : undefined)
  })
  // A panel asked to start or join something: the session runs in the main window.
  ipcMain.on('bell:panel-join', (_e, intent: unknown) => {
    if (!win || win.isDestroyed()) createWindow()
    const target = win
    if (!target) return
    if (target.isMinimized()) target.restore()
    target.focus()
    const send = () => target.webContents.send('bell:join-intent', intent)
    if (target.webContents.isLoading()) target.webContents.once('did-finish-load', send)
    else send()
  })
  // Profile and settings changed in one window: tell the others to re-read.
  ipcMain.on('bell:state-changed', (e) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.webContents.id !== e.sender.id) w.webContents.send('bell:state-changed')
    }
  })
}

/* ------------------------------------------------------------------ *
 * Zpot sign-in window
 *
 * Accounts are Catalyst accounts, and Catalyst only signs people in on its own
 * pages. The Zpot login page opens here in a window of its own, with its own
 * cookie jar, and when it finishes it navigates to
 * auth.html?done=desktop&code=... That navigation is caught here, never
 * loaded, and the one-time code goes back to the renderer, which redeems it
 * with the verifier only it holds.
 * ------------------------------------------------------------------ */

const AUTH_PARTITION = 'persist:zpot-auth'
let authWindow: BrowserWindow | null = null

function openSignIn(raw: unknown): Promise<string> {
  let start: URL
  try {
    start = new URL(String(raw))
  } catch {
    return Promise.reject(new Error('Sign-in page address is not valid.'))
  }
  const trusted = /\.catalystserverless\.(in|com|eu|com\.au|jp|ca|sa)$/.test(start.hostname)
  if (start.protocol !== 'https:' || !trusted || start.searchParams.get('return') !== 'desktop') {
    return Promise.reject(new Error('Sign-in page address is not valid.'))
  }
  authWindow?.close()
  return new Promise((resolve, reject) => {
    const w = new BrowserWindow({
      width: 480,
      height: 720,
      parent: win ?? undefined,
      title: 'Sign in to Zpot',
      autoHideMenuBar: true,
      webPreferences: { partition: AUTH_PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false },
    })
    authWindow = w
    let settled = false
    const finish = (target: string) => {
      let next: URL
      try { next = new URL(target) } catch { return false }
      if (next.origin !== start.origin || next.pathname !== start.pathname || next.searchParams.get('done') !== 'desktop') return false
      settled = true
      const code = next.searchParams.get('code')
      if (code) resolve(code)
      else reject(new Error('cancelled'))
      setImmediate(() => { if (!w.isDestroyed()) w.close() })
      return true
    }
    w.webContents.on('will-navigate', (event, target) => { if (finish(target)) event.preventDefault() })
    w.webContents.on('will-redirect', (event, target) => { if (finish(target)) event.preventDefault() })
    w.webContents.on('did-navigate', (_event, target) => { finish(target) })
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    w.on('closed', () => {
      if (authWindow === w) authWindow = null
      if (!settled) reject(new Error('cancelled'))
    })
    void w.loadURL(start.toString())
  })
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    backgroundColor: '#151922',
    ...titleBarOptions(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // the preload only uses contextBridge + ipcRenderer, which the sandbox allows
      webviewTag: true, // the host workspace is a <webview>
      backgroundThrottling: false, // never freeze the composite loop
    },
  })

  /**
   * The workspace <webview>s, kept so each tab's sound can be captured for the
   * class. See `bell:workspace-audio-source` and src/lib/workspaceAudio.ts.
   */
  /**
   * The workspace <webview> loads any website the host types, so its settings
   * are decided here, not by the page that created it. Without this, any script
   * that ever ran in Zpot's page could create a <webview nodeintegration> and
   * own the machine.
   */
  win.webContents.on('will-attach-webview', (event, prefs, params) => {
    delete (prefs as { preload?: string }).preload
    delete (prefs as { preloadURL?: string }).preloadURL
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    prefs.webSecurity = true
    prefs.allowRunningInsecureContent = false
    const src = params.src || 'about:blank'
    if (params.partition !== 'persist:bell-workspace' || !/^(https?:|file:|about:blank)/i.test(src)) {
      console.warn(`[bell] refused a webview (${params.partition}, ${src.slice(0, 80)})`)
      event.preventDefault()
    }
  })

  win.webContents.on('did-attach-webview', (_event, guest) => {
    const id = guest.id
    workspaceGuests.set(id, guest)
    guest.once('destroyed', () => workspaceGuests.delete(id))
  })

  win.once('ready-to-show', () => win?.show())
  // The traffic lights vanish in full screen; tell the page so it drops the gap kept for them.
  win.on('enter-full-screen', () => win?.webContents.send('bell:fullscreen', true))
  win.on('leave-full-screen', () => win?.webContents.send('bell:fullscreen', false))
  win.on('closed', () => {
    win = null
  })

  /**
   * Anything that tries to open a new window goes to the real browser instead,
   * so the shared workspace can never be hijacked by a popup.
   *
   * One exception, and it is narrow: Bell's own pop-out register. It opens
   * `about:blank` under a frame name only Bell uses, and it has to stay inside
   * the app — handing it to Safari would give the host an empty page instead
   * of their class. Both conditions are required, so a page in the workspace
   * cannot claim it by opening a blank window of its own.
   */
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank' && frameName === 'bell-people') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 760,
          minWidth: 320,
          minHeight: 360,
          backgroundColor: '#0f1218',
          autoHideMenuBar: true,
          title: 'Zpot — People',
        },
      }
    }
    openExternalSafely(url)
    return { action: 'deny' }
  })

  if (isDev) {
    win.loadURL('http://localhost:5173')
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

/* ------------------------------------------------------------------ *
 * Permissions + capture
 * ------------------------------------------------------------------ */

function wireSession() {
  const ses = session.defaultSession

  ses.setUserAgent(CHROME_UA)

  // Lock the renderer down in packaged builds. Not in dev: Vite's React-refresh
  // preamble is an inline script, and blocking it breaks hot reload.
  if (!isDev) {
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          /**
           * Tight, with two deliberate openings for the background effect.
           *
           * `cdn.jsdelivr.net` and `'wasm-unsafe-eval'`: blurring or replacing
           * what is behind someone needs MediaPipe's selfie segmenter, which
           * arrives as a script plus a WebAssembly module. Without the host in
           * `script-src` the loader's <script> tag is refused, and without
           * wasm-unsafe-eval Chromium will not compile the module it fetches —
           * the first shows up as "your background could not be applied" and
           * the second as nothing at all.
           *
           * `blob:` in script-src and worker-src is the same story: the
           * runtime starts its own worker from a blob URL.
           *
           * One pinned host, and everything else stays as it was. The renderer
           * has context isolation on and no Node, so what this widens is the
           * ability to run that CDN's code in the page — not to reach the
           * machine underneath it.
           */
          'Content-Security-Policy': [
            "default-src 'self'; " +
              "script-src 'self' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net; " +
              "worker-src 'self' blob:; " +
              "style-src 'self' 'unsafe-inline'; " +
              'img-src \'self\' data: blob: https://fonts.gstatic.com; ' +
              "media-src 'self' blob: mediastream:; " +
              'connect-src \'self\' ws: wss: http: https:; ' +
              "frame-src 'none'; " +
              "object-src 'none'",
          ],
        },
      })
    })
  }

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    // Camera, microphone and screen are for Zpot's own page only — never for
    // anything else that might end up in a Zpot window.
    const requester = (details as { requestingUrl?: string }).requestingUrl || wc?.getURL()
    if (!isAppPage(requester) && !(requester ?? '').startsWith('about:blank')) return callback(false)
    const allowed = [
      'media',
      'mediaKeySystem',
      'display-capture',
      'clipboard-read',
      'clipboard-sanitized-write',
      'fullscreen',
    ]
    callback(allowed.includes(permission))
  })

  ses.setPermissionCheckHandler((wc, permission, origin) => {
    const page = wc?.getURL()
    const ours = isAppPage(page) || (page ?? '').startsWith('about:blank') || isBellOrigin(origin)
    return ours && ['media', 'display-capture', 'clipboard-read', 'fullscreen'].includes(permission)
  })

  // getDisplayMedia() from the renderer must resolve to *our own window*, with
  // no system picker — the host is sharing the Bell workspace, not an arbitrary
  // screen. We crop to the workspace rect on the canvas side.
  ses.setDisplayMediaRequestHandler(
    async (_request, callback) => {
      /**
       * Bell 3: the person picked a whole screen or another app's window in
       * Bell's own picker (bell:share-sources), so this request is for that —
       * once. Consumed here so the next class workspace capture goes back to
       * Bell's own window, never to something chosen an hour ago.
       */
      const chosen = pendingShareSource
      pendingShareSource = null
      if (chosen) {
        try {
          const sources = await desktopCapturer.getSources({
            types: ['screen', 'window'],
            thumbnailSize: { width: 0, height: 0 },
            fetchWindowIcons: false,
          })
          const source = sources.find((s) => s.id === chosen.id)
          if (!source) return callback({})
          // System sound comes with a whole screen where the OS allows it (Windows).
          const loopback = chosen.audio && source.id.startsWith('screen:') && process.platform === 'win32'
          return callback(loopback ? { video: source, audio: 'loopback' } : { video: source })
        } catch (err) {
          console.error('[bell] chosen share source failed:', err)
          return callback({})
        }
      }
      try {
        const sources = await desktopCapturer.getSources({
          types: ['window'],
          thumbnailSize: { width: 0, height: 0 },
          fetchWindowIcons: false,
        })
        const selfId = win?.getMediaSourceId()
        const source = sources.find((s) => s.id === selfId)
        // Deliberately no fallback. If our own window is not in the list
        // (minimised, on another Space, permission revoked), failing is the only
        // safe answer — sources[0] is some other app's window, and sharing it to
        // the whole room without a picker would be a privacy incident.
        if (!source) {
          console.error('[bell] own window not found among capture sources; refusing to share')
          return callback({})
        }
        /**
         * Picture only. The workspace's sound now comes from capturing each tab
         * — see src/lib/workspaceAudio.ts — because the frame captured here was
         * fixed at the moment sharing began: a tab that then navigated (a
         * YouTube result, say) left the capture listening to a dead frame, and
         * the class heard nothing for the rest of the lesson.
         */
        callback({ video: source })
      } catch (err) {
        console.error('[bell] display media request failed:', err)
        callback({})
      }
    },
    { useSystemPicker: false },
  )

  // The workspace <webview>s share one persistent partition, so the host stays
  // signed in to Google across meetings — and across tabs — without that
  // session ever touching app state.
  const workspace = session.fromPartition('persist:bell-workspace')
  workspace.setUserAgent(CHROME_UA)
  workspace.setPermissionRequestHandler((_wc, permission, callback, details) => {
    /**
     * Websites in the workspace never get the camera or microphone — with one
     * exception that is not a website at all: Bell capturing a tab's sound for
     * the class (src/lib/workspaceAudio.ts).
     *
     * Chromium asks the *captured* tab's session to approve a tab capture, so
     * without this the capture was refused and the class heard nothing. The
     * two requests are easy to tell apart, measured: a website asking for its
     * own microphone arrives with `mediaTypes: ['audio']` and its own origin;
     * Bell's capture arrives with no media types and Bell's own page as the
     * origin, which no website can present.
     */
    if (permission === 'media') {
      const media = details as { mediaTypes?: string[]; securityOrigin?: string }
      const fromBell = isBellOrigin(media.securityOrigin)
      callback(fromBell && (media.mediaTypes?.length ?? 0) === 0)
      return
    }
    callback(['fullscreen', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission))
  })
}

/**
 * Camera and microphone permission, which the two platforms treat differently.
 *
 * macOS gates all three and can prompt for two of them. Windows gates camera
 * and microphone through its own privacy settings but has no API to prompt, and
 * does not gate screen capture at all — which is why hosting on Windows needs
 * none of the Screen Recording ceremony that macOS does.
 */
async function requestMediaAccess() {
  if (IS_MAC) {
    const camera = systemPreferences.getMediaAccessStatus('camera')
    const microphone = systemPreferences.getMediaAccessStatus('microphone')
    if (camera !== 'granted') await systemPreferences.askForMediaAccess('camera')
    if (microphone !== 'granted') await systemPreferences.askForMediaAccess('microphone')
    return {
      camera: systemPreferences.getMediaAccessStatus('camera'),
      microphone: systemPreferences.getMediaAccessStatus('microphone'),
      // No prompt API exists for this one — it is granted by hand in
      // System Settings › Privacy & Security › Screen Recording.
      screen: systemPreferences.getMediaAccessStatus('screen'),
    }
  }

  if (process.platform === 'win32') {
    return {
      camera: systemPreferences.getMediaAccessStatus('camera'),
      microphone: systemPreferences.getMediaAccessStatus('microphone'),
      screen: 'granted',
    }
  }

  return { camera: 'granted', microphone: 'granted', screen: 'granted' }
}

/* ------------------------------------------------------------------ *
 * Updates
 *
 * The rule that shapes all of this: never interrupt a live class. Ninety
 * people are watching one person's screen, and an app that restarts itself
 * mid-sentence is worse than an app that is a version behind.
 *
 * So the update downloads quietly in the background and then waits. It applies
 * when the person quits Bell of their own accord, or when they press the button
 * that only ever appears in the lobby. Nothing is ever forced.
 * ------------------------------------------------------------------ */

type UpdateState = {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'
  version?: string
  percent?: number
  message?: string
}

let updateState: UpdateState = { status: 'idle' }

let announced = ''

function setUpdateState(next: UpdateState) {
  updateState = next
  win?.webContents.send('bell:update-state', next)
  // The banner only shows on the home screen, so say it once outside the app
  // too. Clicking it brings Zpot forward, where the Restart button is.
  if (next.status !== 'ready' || !next.version || announced === next.version) return
  announced = next.version
  if (!Notification.isSupported()) return
  const note = new Notification({
    title: `Zpot ${next.version} is ready`,
    body: 'It installs the next time you quit Zpot. Open Zpot to restart now.',
  })
  note.on('click', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })
  note.show()
}

// macOS: Zpot's own streaming updater (see mac-update.ts for why not Squirrel).
const macUpdater = IS_MAC ? createMacUpdater(setUpdateState) : null

function wireUpdater() {
  // In development there is no signed bundle to replace, and electron-updater
  // would spend every launch logging the same complaint.
  if (!app.isPackaged) return
  if (macUpdater) { macUpdater.start(); return }

  autoUpdater.autoDownload = true
  // The safe default: whatever has been downloaded is applied the next time
  // Bell quits normally. Most people never see an update prompt at all.
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = null

  autoUpdater.on('checking-for-update', () => setUpdateState({ status: 'checking' }))

  autoUpdater.on('update-available', (info) =>
    setUpdateState({ status: 'downloading', version: info.version, percent: 0 }),
  )

  autoUpdater.on('update-not-available', () => setUpdateState({ status: 'idle' }))

  autoUpdater.on('download-progress', (progress) =>
    setUpdateState({
      status: 'downloading',
      version: updateState.version,
      percent: Math.round(progress.percent),
    }),
  )

  autoUpdater.on('update-downloaded', (info) =>
    setUpdateState({ status: 'ready', version: info.version }),
  )

  autoUpdater.on('error', (err) => {
    // Not worth a dialog. A failed update check is not the user's problem, and
    // the most common cause is simply being off the corporate network.
    console.error('[bell] update check failed:', err)
    setUpdateState({ status: 'error', message: err?.message ?? String(err) })
  })

  const check = () => autoUpdater.checkForUpdates().catch(() => undefined)
  check()
  // Long enough that a class is never competing with a download for bandwidth
  // more than a couple of times a day.
  setInterval(check, 4 * 60 * 60 * 1000)
}

/* ------------------------------------------------------------------ *
 * Recording
 *
 * The file is written here, in the main process, never in the renderer. A
 * two-hour class is gigabytes; holding that in a tab to write it in one go at
 * the end is how you lose the whole lesson to a crash in the last minute.
 * Chunks arrive over IPC as MediaRecorder produces them and are appended
 * straight away.
 * ------------------------------------------------------------------ */

type ActiveRecording = {
  stream: fs.WriteStream
  path: string
  folder: string
  name: string
  bytes: number
}

let recording: ActiveRecording | null = null

/** Windows forbids these outright; macOS only minds the separator. */
function safeFilePart(value: string, max = 60) {
  return (
    String(value || '')
      // eslint-disable-next-line no-control-regex
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max) || 'Class'
  )
}

function stamp(date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}-${pad(date.getMinutes())}`
  )
}

/**
 * Where recordings live: the configured folder, else a Bell folder inside the
 * system's own video directory — ~/Movies/Bell on a Mac, Videos\Bell on Windows.
 */
function recordingsFolder() {
  const configured = loadConfig().recordingsDir
  // Recordings made before the rename stay where they are.
  const old = path.join(app.getPath('videos'), 'Bell')
  return configured || (fs.existsSync(old) ? old : path.join(app.getPath('videos'), 'Zpot'))
}

/**
 * The recordings folder, ready to write to — shared by recordings and clips.
 *
 * A folder on an external drive is never recreated: mkdir -p would rebuild the
 * path of an ejected drive inside its mount point, and the lesson would record
 * into a directory that vanishes when the drive comes back. That rule used to
 * cover every chosen folder, though, and so a folder in the host's own home
 * that had simply been deleted — "Downloads/recorded class", in practice —
 * made every recording fail with an error about reconnecting a drive. A folder
 * on this Mac's own disk whose parent is still there is recreated instead.
 */
async function readyRecordingsFolder(): Promise<string> {
  const configured = loadConfig().recordingsDir
  const folder = recordingsFolder()
  try {
    await fs.promises.access(folder, fs.constants.W_OK)
    return folder
  } catch {
    /* missing or not writable — see below */
  }
  const external = path.resolve(folder).startsWith('/Volumes/')
  const parentThere = fs.existsSync(path.dirname(folder))
  if (!configured || (!external && parentThere)) {
    try {
      await fs.promises.mkdir(folder, { recursive: true })
      await fs.promises.access(folder, fs.constants.W_OK)
      return folder
    } catch {
      /* fall through to the explanation */
    }
  }
  throw new Error(
    external
      ? `Zpot cannot write to ${folder}. Reconnect the drive it is on, or choose a different folder for recordings.`
      : `Zpot cannot write to ${folder}. Choose a different folder for recordings.`,
  )
}

function closeRecordingStream(active: ActiveRecording) {
  return new Promise<void>((resolve) => {
    active.stream.end(() => resolve())
  })
}

async function startRecording(meta: {
  className: string
  code: string
  container?: 'mp4' | 'webm'
  kind?: 'meeting' | 'class'
}) {
  // One at a time. A second start would orphan the first file handle and leave
  // a half-written recording nobody ever closes.
  if (recording) throw new Error('A recording is already running.')
  const folder = await readyRecordingsFolder()
  // "Zpot meeting - …" vs "Zpot - …": the Recordings page tells them apart by name.
  const label = meta.kind === 'meeting' ? 'Zpot meeting' : 'Zpot'
  const name = `${label} - ${safeFilePart(meta.className)} - ${safeFilePart(meta.code, 12)} - ${stamp()}`
  // Named after the container the renderer's MediaRecorder actually accepted,
  // not after a guess: a .mp4 holding WebM bytes is worse than either.
  const ext = meta.container === 'webm' ? 'webm' : 'mp4'
  let file = path.join(folder, `${name}.${ext}`)
  // Two classes of the same name started inside one minute would otherwise
  // overwrite each other's recording.
  for (let n = 2; fs.existsSync(file); n++) file = path.join(folder, `${name} (${n}).${ext}`)
  const stream = fs.createWriteStream(file, { flags: 'w' })
  await new Promise<void>((resolve, reject) => {
    stream.once('open', () => resolve())
    stream.once('error', reject)
  })
  recording = { stream, path: file, folder, name: path.basename(file), bytes: 0 }
  console.log(`[bell] recording to ${file}`)
  return { path: file, folder, name: path.basename(file) }
}

/**
 * Append one chunk. Resolves false on failure rather than throwing, because the
 * renderer's answer to "the disk is full" is to stop cleanly and tell the host,
 * not to unwind through an exception mid-class.
 */
async function writeRecording(chunk: Uint8Array) {
  const active = recording
  if (!active) return false
  try {
    const buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const written = active.stream.write(buffer)
    active.bytes += buffer.byteLength
    // write() returning false means the internal buffer is full. Waiting for
    // 'drain' pushes that backpressure all the way to the renderer, which is
    // already awaiting this call — a slow disk throttles the recorder instead
    // of growing an unbounded queue in memory.
    if (!written) {
      await new Promise<void>((resolve, reject) => {
        active.stream.once('drain', resolve)
        active.stream.once('error', reject)
      })
    }
    return true
  } catch (err) {
    console.error('[bell] recording write failed:', err)
    return false
  }
}

async function stopRecording(vtt: string | null) {
  const active = recording
  recording = null
  if (!active) return null
  await closeRecordingStream(active)
  // The transcript takes the video's name, which is what every player looks for
  // when it goes hunting for subtitles.
  let vttPath: string | null = null
  if (vtt && vtt.trim()) {
    // Either container, so the transcript always sits beside its video with the
    // same stem — which is what every player looks for.
    vttPath = active.path.replace(/\.(mp4|webm)$/i, '.vtt')
    try {
      await fs.promises.writeFile(vttPath, vtt, 'utf8')
    } catch (err) {
      console.error('[bell] could not write the transcript:', err)
      vttPath = null
    }
  }
  console.log(`[bell] recording saved: ${active.path} (${active.bytes} bytes)`)
  return { path: active.path, bytes: active.bytes, vttPath }
}

async function cancelRecording() {
  const active = recording
  recording = null
  if (!active) return
  await closeRecordingStream(active)
  try {
    await fs.promises.rm(active.path, { force: true })
  } catch (err) {
    console.error('[bell] could not remove the cancelled recording:', err)
  }
}

/* ------------------------------------------------------------------ *
 * The menu, which exists for the clip hotkeys
 *
 * Accelerators on menu items rather than `globalShortcut`, deliberately.
 * A global shortcut would take F8 and Cmd+2 away from every other app on the
 * Mac for as long as Bell is open — Cmd+2 alone is "second tab" in every
 * browser and "second workspace" in half the editors. A menu accelerator fires
 * only while Bell is focused, works whichever part of the window has focus
 * (including the embedded browser), and has the side benefit of being
 * discoverable: somebody can find the feature by looking in the menu bar.
 *
 * The Edit roles are not optional. Replacing the default menu without them
 * would break copy, paste and select-all in every text field on macOS.
 * ------------------------------------------------------------------ */

/** Cmd+2 … Cmd+9 save that many minutes; F8 saves one. */
const CLIP_MINUTES = [1, 2, 3, 4, 5, 6, 7, 8, 9]

function clipAccelerator(minutes: number) {
  return minutes === 1 ? 'F8' : `CommandOrControl+${minutes}`
}

function buildMenu() {
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(IS_MAC
      ? ([{ role: 'appMenu' }] as Electron.MenuItemConstructorOptions[])
      : []),
    { role: 'editMenu' },
    {
      label: 'Clip',
      submenu: [
        ...CLIP_MINUTES.map((minutes) => ({
          label:
            minutes === 1
              ? 'Save the last minute'
              : `Save the last ${minutes} minutes`,
          accelerator: clipAccelerator(minutes),
          click: () => win?.webContents.send('bell:save-clip', minutes),
        })),
        { type: 'separator' as const },
        {
          label: 'Recordings folder',
          click: () => shell.openPath(recordingsFolder()),
        },
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/* ------------------------------------------------------------------ *
 * Clips
 *
 * A clip is a separate file with a separate sink, because it is written while a
 * full recording may also be running and the two must not share a stream. It
 * is also much simpler: opened, written once from the replay buffer, closed.
 * No pause, no transcript.
 * ------------------------------------------------------------------ */

let clip: ActiveRecording | null = null

async function startClip(meta: { className: string; code: string; container?: 'mp4' | 'webm' }) {
  if (clip) throw new Error('A clip is already being saved.')
  const folder = await readyRecordingsFolder()
  const ext = meta.container === 'webm' ? 'webm' : 'mp4'
  // "clip" in the name so a folder of lessons does not become a folder of
  // things the host has to open to tell apart.
  const name = `Zpot clip - ${safeFilePart(meta.className)} - ${safeFilePart(meta.code, 12)} - ${stamp()}`
  let file = path.join(folder, `${name}.${ext}`)
  for (let n = 2; fs.existsSync(file); n++) file = path.join(folder, `${name} (${n}).${ext}`)
  const stream = fs.createWriteStream(file, { flags: 'w' })
  await new Promise<void>((resolve, reject) => {
    stream.once('open', () => resolve())
    stream.once('error', reject)
  })
  clip = { stream, path: file, folder, name: path.basename(file), bytes: 0 }
  return { path: file, folder, name: path.basename(file) }
}

async function writeClip(chunk: Uint8Array) {
  const active = clip
  if (!active) return false
  try {
    const buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const written = active.stream.write(buffer)
    active.bytes += buffer.byteLength
    if (!written) {
      await new Promise<void>((resolve, reject) => {
        active.stream.once('drain', resolve)
        active.stream.once('error', reject)
      })
    }
    return true
  } catch (err) {
    console.error('[bell] clip write failed:', err)
    return false
  }
}

async function stopClip() {
  const active = clip
  clip = null
  if (!active) return null
  await closeRecordingStream(active)
  console.log(`[bell] clip saved: ${active.path} (${active.bytes} bytes)`)
  return { path: active.path, bytes: active.bytes, vttPath: null }
}

async function cancelClip() {
  const active = clip
  clip = null
  if (!active) return
  await closeRecordingStream(active)
  try {
    await fs.promises.rm(active.path, { force: true })
  } catch (err) {
    console.error('[bell] could not remove the abandoned clip:', err)
  }
}

/* ------------------------------------------------------------------ *
 * IPC
 * ------------------------------------------------------------------ */

function wireIpc() {
  /**
   * Bell 3 screen picker: every screen and window, with thumbnails, for the
   * renderer's own chooser. Bell's own windows are left out — sharing the
   * meeting into itself is a hall of mirrors.
   */
  registerGoogleIpc()
  registerPanelIpc()
  ipcMain.handle('bell:share-sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 200 },
      fetchWindowIcons: true,
    })
    const own = new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()))
    return sources
      .filter((s) => !own.has(s.id))
      .map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL(),
        icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : '',
      }))
  })
  ipcMain.handle('bell:choose-share-source', (_e, id: string, audio: boolean) => {
    pendingShareSource = typeof id === 'string' && id ? { id, audio: Boolean(audio) } : null
  })

  /**
   * Bell 3 Recordings page: what is in the recordings folder, newest first.
   * Only video files at the top level — that is where recordings and clips
   * are written — each with its caption file when one sits beside it.
   */
  ipcMain.handle('bell:recordings-list', async () => {
    const folder = recordingsFolder()
    let names: string[] = []
    try {
      names = await fs.promises.readdir(folder)
    } catch {
      return { folder, items: [] }
    }
    const items = []
    for (const name of names) {
      const ext = path.extname(name).slice(1).toLowerCase()
      if (!['mp4', 'webm', 'mov', 'm4v', 'mkv'].includes(ext)) continue
      const full = path.join(folder, name)
      try {
        const stat = await fs.promises.stat(full)
        if (!stat.isFile()) continue
        const vtt = full.replace(/\.[^.]+$/, '.vtt')
        const hasVtt = fs.existsSync(vtt)
        items.push({
          name,
          path: full,
          url: pathToFileURL(full).href,
          bytes: stat.size,
          modifiedAt: stat.mtimeMs,
          vttUrl: hasVtt ? pathToFileURL(vtt).href : null,
          clip: /clip/i.test(name),
          kind: /clip/i.test(name) ? 'clip' : /^zpot meeting\b/i.test(name) ? 'meeting' : 'class',
        })
      } catch {
        /* vanished between readdir and stat */
      }
    }
    items.sort((a, b) => b.modifiedAt - a.modifiedAt)
    return { folder, items }
  })
  // The assistant summarises a recording from its transcript. Only a .vtt
  // inside the recordings folder can be read, and only as text.
  ipcMain.handle('bell:recording-transcript', async (_e, target: unknown) => {
    if (typeof target !== 'string') return ''
    const folder = path.resolve(recordingsFolder())
    const vtt = path.resolve(target.replace(/\.[^.\\/]+$/, '.vtt'))
    if (!vtt.startsWith(folder + path.sep) || !vtt.endsWith('.vtt')) return ''
    try {
      const text = await fs.promises.readFile(vtt, 'utf8')
      return text.slice(0, 2_000_000)
    } catch {
      return ''
    }
  })
  ipcMain.handle('bell:recording-trash', async (_e, target: string) => {
    // Only ever inside the recordings folder, and to the Trash — recoverable.
    const folder = path.resolve(recordingsFolder())
    const full = path.resolve(String(target || ''))
    if (!full.startsWith(folder + path.sep)) return false
    await shell.trashItem(full)
    const vtt = full.replace(/\.[^.]+$/, '.vtt')
    if (fs.existsSync(vtt)) await shell.trashItem(vtt).catch(() => undefined)
    return true
  })

  ipcMain.handle('bell:get-config', () => loadConfig())

  ipcMain.handle('zpot:sign-in', (_e, url: unknown) => openSignIn(url))
  ipcMain.handle('zpot:sign-out', async () => {
    authWindow?.close()
    await session.fromPartition(AUTH_PARTITION).clearStorageData()
  })

  ipcMain.handle('bell:save-config', (_e, patch: Partial<BellConfig>) => {
    /**
     * Personal preferences only. The server addresses (tokenEndpoint,
     * livekitUrl) and the recordings folder are never taken from the page:
     * rewriting the first sends every future class to someone else's server,
     * and widening the second widens what the recording-file handlers may
     * touch. The folder changes only through the OS folder picker.
     */
    const RENDERER_KEYS = ['captionsLang', 'defaultClassName', 'searchEngines', 'workspaceFps', 'workspaceBitrate'] as const
    const clean = Object.fromEntries(
      Object.entries(patch ?? {}).filter(([key]) => (RENDERER_KEYS as readonly string[]).includes(key)),
    ) as Partial<BellConfig>
    // storedConfig(), not loadConfig(): saving a caption language must not also
    // write out whatever BELL_* this particular launch was given. See storedConfig.
    const next = { ...storedConfig(), ...clean }
    fs.mkdirSync(path.dirname(userConfigPath()), { recursive: true })
    fs.writeFileSync(userConfigPath(), JSON.stringify(next, null, 2), 'utf8')
    return next
  })

  ipcMain.handle('bell:get-profile', () => loadProfile())
  ipcMain.handle('bell:clear-profile', () => clearProfile())
  ipcMain.handle('bell:save-profile', (_e, profile: { name: string; email: string }) =>
    saveProfile(profile),
  )

  ipcMain.handle('bell:request-media-access', () => requestMediaAccess())

  // Windows and Linux do not gate window capture at all, so hosting there needs
  // no permission step and the app should not pretend otherwise.
  ipcMain.handle('bell:screen-permission', () =>
    IS_MAC ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
  )

  ipcMain.handle('bell:open-screen-settings', () => {
    if (!IS_MAC) return
    shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    )
  })

  ipcMain.handle('bell:open-pdf', async () => {
    if (!win) return null
    const result = await dialog.showOpenDialog(win, {
      title: 'Open a PDF in the workspace',
      properties: ['openFile'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
      defaultPath: path.join(os.homedir(), 'Documents'),
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const filePath = result.filePaths[0]
    return { path: filePath, name: path.basename(filePath), url: `file://${encodeURI(filePath)}` }
  })

  /**
   * Photos and videos for the workspace, opened as tabs like a PDF.
   *
   * A tab rather than an element drawn in Bell's own page, for the same reason
   * the PDF is one: it is then just another workspace tab, captured, shared
   * and — for a video — heard by the class through the per-tab sound capture,
   * with nothing special about it.
   *
   * iPhone photos arrive as HEIC, which Chromium cannot display, so those are
   * converted to JPEG first with macOS's own `sips` into a temporary folder.
   * Several files at once is allowed: a teacher with a lesson's worth of
   * pictures gets a tab each.
   */
  ipcMain.handle('bell:open-media', async () => {
    if (!win) return []
    const result = await dialog.showOpenDialog(win, {
      title: 'Show photos or videos in the workspace',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Photos and videos', extensions: [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS] },
        { name: 'Photos', extensions: IMAGE_EXTENSIONS },
        { name: 'Videos', extensions: VIDEO_EXTENSIONS },
      ],
      defaultPath: path.join(os.homedir(), 'Pictures'),
    })
    if (result.canceled) return []
    const opened: { name: string; url: string; kind: 'image' | 'video' }[] = []
    for (const filePath of result.filePaths) {
      const ext = path.extname(filePath).slice(1).toLowerCase()
      const kind = VIDEO_EXTENSIONS.includes(ext) ? 'video' : 'image'
      let shown = filePath
      if (ext === 'heic' || ext === 'heif') {
        try {
          shown = await heicToJpeg(filePath)
        } catch (err) {
          console.error('[bell] could not convert', filePath, err)
          continue
        }
      }
      // pathToFileURL, not string concatenation: a photo called "Class #3.jpg"
      // would otherwise lose everything after the # as a URL fragment.
      opened.push({ name: path.basename(filePath), url: pathToFileURL(shown).href, kind })
    }
    return opened
  })

  ipcMain.handle('bell:app-info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    userDataPath: app.getPath('userData'),
    isPackaged: app.isPackaged,
    // What macOS calls us in Privacy & Security. Running from `npm run dev` the
    // binary is Electron's own, so the Screen Recording list shows "Electron"
    // and not "Bell" — the single most confusing thing about setting this up.
    permissionName: app.isPackaged ? 'Zpot' : 'Electron',
    // The renderer stamps this on <html> so platform-specific chrome (the gap
    // left for macOS traffic lights, for one) applies only where it belongs.
    isMac: IS_MAC,
  }))

  ipcMain.handle('bell:update-state', () => updateState)

  ipcMain.on('bell:install-update', () => {
    if (updateState.status !== 'ready') return
    if (macUpdater) { macUpdater.installNow(); return }
    // isSilent true, isForceRunAfter true: no installer UI, Bell comes back up.
    autoUpdater.quitAndInstall(true, true)
  })

  ipcMain.handle('bell:recording-start', (_e, meta: { className: string; code: string; container?: 'mp4' | 'webm'; kind?: 'meeting' | 'class' }) =>
    startRecording(meta),
  )
  ipcMain.handle('bell:recording-write', (_e, chunk: Uint8Array) => writeRecording(chunk))
  ipcMain.handle('bell:recording-stop', (_e, args: { vtt: string | null }) =>
    stopRecording(args?.vtt ?? null),
  )
  ipcMain.handle('bell:recording-cancel', () => cancelRecording())

  ipcMain.handle(
    'bell:clip-start',
    (_e, meta: { className: string; code: string; container?: 'mp4' | 'webm' }) => startClip(meta),
  )
  ipcMain.handle('bell:clip-write', (_e, chunk: Uint8Array) => writeClip(chunk))
  ipcMain.handle('bell:clip-stop', () => stopClip())
  ipcMain.handle('bell:clip-cancel', () => cancelClip())

  // Where a recording would actually land right now — the chosen folder, or
  // Videos/Bell. The UI must never reconstruct this string for itself.
  ipcMain.handle('bell:recording-folder', () => recordingsFolder())


  ipcMain.handle('bell:recording-choose-folder', async () => {
    if (!win) return null
    const result = await dialog.showOpenDialog(win, {
      title: 'Where should Zpot save recordings?',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: recordingsFolder(),
      buttonLabel: 'Save recordings here',
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const folder = result.filePaths[0]
    // One write, so the path and the acceptance can never disagree.
    const next = { ...storedConfig(), recordingsDir: folder, recordingsChosenAt: Date.now() }
    fs.mkdirSync(path.dirname(userConfigPath()), { recursive: true })
    fs.writeFileSync(userConfigPath(), JSON.stringify(next, null, 2), 'utf8')
    return folder
  })

  ipcMain.handle('bell:reveal', (_e, target: string) => {
    // Only ever a path this process handed out; showItemInFolder selects the
    // file rather than opening it, so a stray click cannot run anything.
    if (typeof target !== 'string' || !target) return
    const folder = path.resolve(recordingsFolder())
    const asked = path.resolve(target)
    const inside = asked === folder || asked.startsWith(folder + path.sep)
    if (inside) shell.showItemInFolder(target)
  })

  /**
   * The renderer switched workspace tabs.
   *
   * Audio capture is offered one frame, and with a strip of tabs the only
   * thing that knows which one the class is being shown is the renderer.
   */
  /* ---------------- live subtitles, on this machine ---------------- */

  /**
   * Fetch Silero once, if it is not already here.
   *
   * Two megabytes, and the single most valuable two megabytes in this feature:
   * it is what stops Whisper being asked to transcribe silence. Failure is not
   * reported anywhere — captions still work without it, just more credulously
   * — so this is deliberately quiet.
   */
  /**
   * The models that ship inside Bell (Resources/models), or null in a build
   * that was packed without them — then they are downloaded on first use.
   */
  function bundledModels(): string | null {
    const candidates = [path.join(process.resourcesPath, 'models'), path.join(app.getAppPath(), 'models')]
    return candidates.find((dir) => fs.existsSync(path.join(dir, 'onnx-community', 'whisper-small', 'config.json'))) ?? null
  }

  async function ensureVoiceDetector(modelDir: string) {
    const target = path.join(modelDir, 'onnx-community', 'silero-vad', 'onnx', 'model.onnx')
    if (fs.existsSync(target)) return
    try {
      const res = await fetch(
        'https://huggingface.co/onnx-community/silero-vad/resolve/main/onnx/model.onnx',
      )
      if (!res.ok) return
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()))
    } catch {
      /* offline, or the hub moved. Whisper still runs. */
    }
  }


  /**
   * The recogniser runs in a child process; this is the bridge to it.
   *
   * Only the plumbing lives here. Everything about *how* speech becomes text
   * is in speech.ts, and everything about where the audio comes from is in the
   * renderer — this end knows only how to start one, pass bytes through, and
   * make sure it dies when the class does.
   */
  let speech: UtilityProcess | null = null

  const stopSpeech = () => {
    if (!speech) return
    try {
      speech.postMessage({ type: 'close' })
    } catch {
      /* already gone */
    }
    speech.kill()
    speech = null
  }

  ipcMain.handle('bell:speech-open', async (_e, language: string, mode: 'speech' | 'film' = 'speech') => {
    stopSpeech()
    /**
     * Models live in userData, not inside the app bundle.
     *
     * Whisper small is ~240 MB quantised. Bundling it would triple the size of
     * every download for a feature many classes never switch on, and it would
     * be re-downloaded with every update. Here it is fetched once, on the
     * first class that needs it, and kept.
     */
    const modelDir = path.join(app.getPath('userData'), 'caption-models')
    fs.mkdirSync(modelDir, { recursive: true })
    /**
     * Awaited, not fired and forgotten.
     *
     * It is two megabytes and it is fetched once, but the child loads it the
     * moment it starts — so letting the two race means the very first class
     * after an install runs without voice detection, which is precisely the
     * class where Whisper filling the screen with "thank you" would make the
     * feature look broken.
     */
    const shipped = bundledModels()
    if (!shipped) await ensureVoiceDetector(modelDir)

    const child = utilityProcess.fork(path.join(__dirname, 'speech.js'), [], {
      serviceName: 'bell-speech',
      stdio: 'inherit',
    })
    speech = child
    child.on('message', (message: unknown) => {
      // Ignore messages from a recognizer replaced during a microphone toggle.
      if (speech !== child) return
      if (!win || win.isDestroyed()) return
      win.webContents.send('bell:speech-event', message)
    })
    child.on('exit', () => {
      if (speech !== child) return
      speech = null
      if (win && !win.isDestroyed()) {
        win.webContents.send('bell:speech-event', {
          type: 'failed',
          reason: 'The recogniser stopped unexpectedly.',
          fatal: true,
        })
      }
    })
    child.postMessage({
      type: 'open',
      // Films are read ahead of the picture, so they can afford the larger,
      // much more accurate model; live speech keeps the fast one.
      modelId:
        mode === 'film' && shipped && fs.existsSync(path.join(shipped, 'onnx-community', 'whisper-large-v3-turbo', 'config.json'))
          ? 'onnx-community/whisper-large-v3-turbo'
          : 'onnx-community/whisper-small',
      language,
      mode,
      localModelPath: shipped ?? modelDir,
      cacheDir: modelDir,
      allowDownload: true,
    })
    return true
  })

  ipcMain.on('bell:speech-audio', (_e, pcm: Float32Array, final: boolean, seq?: number) => {
    speech?.postMessage({ type: 'audio', pcm, final, ...(typeof seq === 'number' ? { seq } : {}) })
  })

  ipcMain.on('bell:speech-close', () => stopSpeech())

  // A recogniser outliving its window would hold a few hundred megabytes for
  // nothing and keep decoding into a void.
  app.on('before-quit', () => stopSpeech())

  /**
   * The translator, in its own child process — deliberately not the recogniser's.
   *
   * Both are ONNX models and both block the thread they run on for the length
   * of an inference. Sharing one process would mean every translated sentence
   * deafened the recogniser for as long as it took, and audio arriving in that
   * window would simply be dropped. Two processes cost a little memory and buy
   * the ability to translate the last sentence while hearing the next one.
   */
  let translator: UtilityProcess | null = null
  let translateSeq = 0
  const translateWaiting = new Map<
    number,
    { resolve: (text: string) => void; timer: NodeJS.Timeout }
  >()

  const settle = (id: number, text: string) => {
    const waiter = translateWaiting.get(id)
    if (!waiter) return
    clearTimeout(waiter.timer)
    translateWaiting.delete(id)
    waiter.resolve(text)
  }

  const stopTranslator = () => {
    if (!translator) return
    translator.kill()
    translator = null
    // Nobody is coming back with an answer; release every caller rather than
    // leaving subtitles waiting on a process that no longer exists.
    for (const id of [...translateWaiting.keys()]) settle(id, '')
  }

  /**
   * Put the model away when nobody is reading in another language.
   *
   * Loaded, it holds about two gigabytes — most of a 600M-parameter model in
   * eight-bit weights. That is a fair price during a class and an unreasonable
   * one for the rest of the day, and Bell is an app people leave open between
   * lessons. Ten minutes is comfortably longer than a pause in a conversation
   * and much shorter than a gap between classes; reloading afterwards costs a
   * couple of seconds, because by then the file is in the operating system's
   * own cache.
   */
  let translateIdle: NodeJS.Timeout | null = null
  const IDLE_MS = 10 * 60_000

  const touchTranslator = () => {
    if (translateIdle) clearTimeout(translateIdle)
    translateIdle = setTimeout(() => {
      // Never mid-sentence: a pending request means somebody is still waiting.
      if (translateWaiting.size === 0) stopTranslator()
      else touchTranslator()
    }, IDLE_MS)
  }

  function ensureTranslator(): UtilityProcess {
    if (translator) return translator
    const modelDir = path.join(app.getPath('userData'), 'translation-models')
    fs.mkdirSync(modelDir, { recursive: true })

    const child = utilityProcess.fork(path.join(__dirname, 'translate.js'), [], {
      serviceName: 'bell-translate',
      stdio: 'inherit',
    })
    translator = child
    child.on('message', (message: TranslateOut) => {
      if (message.type === 'progress') {
        if (win && !win.isDestroyed()) win.webContents.send('bell:translate-event', message)
        return
      }
      // 'ok' carries the translation; 'failed' carries an empty string, which
      // callers read as "show the original" rather than as an error to display.
      settle(message.id, message.type === 'ok' ? message.text : '')
    })
    child.on('exit', () => {
      if (translator === child) stopTranslator()
    })
    const shippedTranslator = bundledModels()
    child.postMessage({ type: 'open', cacheDir: modelDir, localModelPath: shippedTranslator ?? modelDir })
    return child
  }

  /**
   * Ask the child something and wait, with a ceiling.
   *
   * The ceiling is the point. A subtitle that arrives after the speaker has
   * moved on is not a subtitle, and a model that has wedged must not take the
   * caption band down with it — every timeout resolves to the empty string,
   * which the renderer shows as the original sentence.
   */
  const askTranslator = (
    payload: Record<string, unknown>,
    ms: number,
  ): Promise<string> =>
    new Promise((resolve) => {
      const id = ++translateSeq
      const timer = setTimeout(() => {
        translateWaiting.delete(id)
        resolve('')
      }, ms)
      translateWaiting.set(id, { resolve, timer })
      touchTranslator()
      try {
        ensureTranslator().postMessage({ ...payload, id })
      } catch {
        clearTimeout(timer)
        translateWaiting.delete(id)
        resolve('')
      }
    })

  ipcMain.handle('bell:translate-prepare', async (_e, from: string, to: string) => {
    // Generous: the first pair of a fresh install downloads a model.
    const out = await askTranslator({ type: 'prepare', from, to }, 15 * 60_000)
    return out === 'ready'
  })

  ipcMain.handle('bell:translate-text', (_e, text: string, from: string, to: string) =>
    askTranslator({ type: 'translate', text, from, to }, 30_000),
  )

  app.on('before-quit', () => {
    if (translateIdle) clearTimeout(translateIdle)
    stopTranslator()
  })

  /**
   * A capture id for one workspace tab's sound. See src/lib/workspaceAudio.ts.
   *
   * Only for Bell's own workspace tabs. The id lets the renderer capture that
   * WebContents, so handing one out for any id the renderer names would let a
   * page ask for the sound of anything this process has open.
   */
  ipcMain.handle('bell:workspace-audio-source', (e, webContentsId: number) => {
    const guest = workspaceGuests.get(webContentsId)
    if (!guest || guest.isDestroyed()) return null
    try {
      return guest.getMediaSourceId(e.sender)
    } catch (err) {
      console.error('[bell] no capture id for workspace tab:', err)
      return null
    }
  })

  ipcMain.on('bell:set-fullscreen', (_e, value: boolean) => win?.setFullScreen(value))
  ipcMain.on('bell:quit', () => app.quit())
}

/** Bell's own renderer: the packaged file:// page, or the dev server. */
function isBellOrigin(origin: string | undefined): boolean {
  if (!origin) return false
  // Chromium reports a file:// page's origin as plain "file://", so the exact
  // page cannot be told apart here; the webview partition only ever opens
  // http(s) pages and the host's own picked files, which never ask for media.
  if (origin === 'file://' || origin === 'file:///' || isAppPage(origin)) return true
  return isDev && origin.replace(/\/$/, '') === DEV_ORIGIN
}

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'svg', 'heic', 'heif']
const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'webm']

/** HEIC -> JPEG with macOS's built-in converter, into Bell's temp folder. */
function heicToJpeg(source: string): Promise<string> {
  const folder = path.join(app.getPath('temp'), 'bell-media')
  fs.mkdirSync(folder, { recursive: true })
  const out = path.join(folder, `${path.basename(source, path.extname(source))}-${Date.now()}.jpg`)
  return new Promise((resolve, reject) =>
    execFile('/usr/bin/sips', ['-s', 'format', 'jpeg', source, '--out', out], (err) =>
      err ? reject(err) : resolve(out),
    ),
  )
}

/* ------------------------------------------------------------------ *
 * Lifecycle
 * ------------------------------------------------------------------ */

// BELL_MULTI=1 lets a second copy run on the same Mac, so one person can be the
// host in one window and a participant in another while testing. Each copy gets
// its own userData directory; Chromium refuses to share one between processes.
const allowMultiple = process.env.BELL_MULTI === '1'
if (allowMultiple) {
  app.setPath('userData', path.join(app.getPath('appData'), `Bell-test-${process.pid}`))
} else if (!app.commandLine.hasSwitch('user-data-dir')) {
  // Renamed to Zpot, but the data folder keeps its old name: profile, accounts,
  // settings and downloaded models all carry over.
  app.setPath('userData', path.join(app.getPath('appData'), 'Bell'))
}

const gotLock = allowMultiple || app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(async () => {
    // Bell is dark, full stop. Without this, macOS light mode leaks into the
    // <webview>'s form controls, scrollbars and default page background, and the
    // shared workspace ends up half light and half dark.
    nativeTheme.themeSource = 'dark'
    wireSession()
    wireIpc()
    buildMenu()
    createWindow()
    wireUpdater()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  // Quitting mid-class must still leave a playable file. Without this the
  // process exits with the write stream open and the last chunks unflushed,
  // which truncates the container — the recording will not open at all, rather
  // than simply ending early.
  app.on('before-quit', (event) => {
    if (!recording) return
    event.preventDefault()
    stopRecording(null)
      .catch((err) => console.error('[bell] could not close the recording on quit:', err))
      .finally(() => app.quit())
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

/* ------------------------------------------------------------------ *
 * Google Calendar (Bell 3.0.1)
 *
 * Google's in-page sign-in needs an http(s) origin, and Bell's window is a
 * file:// page, so the desktop app signs in the way Google documents for
 * installed apps: the user's own browser, a one-shot loopback redirect on
 * 127.0.0.1, PKCE. The refresh token is kept encrypted with the OS keychain
 * (safeStorage) in userData and never handed to the page — the page only ever
 * receives short-lived access tokens.
 * ------------------------------------------------------------------ */
// openid + email let us name the account without a Calendar-wide scope
// (calendars.get on "primary" is refused with only calendar.events).
const GOOGLE_SCOPE = 'openid email https://www.googleapis.com/auth/calendar.events'
const googleFile = () => path.join(app.getPath('userData'), 'google-calendar.json')
type GoogleClient = { clientId: string; clientSecret: string }
/** Each account remembers the OAuth client that issued its refresh token. */
type GoogleAccount = { email: string; refresh: string } & GoogleClient
type GoogleSaved = { accounts: GoogleAccount[] }

const isClientId = (v: string) => /\.apps\.googleusercontent\.com$/.test(v)

/**
 * Zpot's own "Desktop app" OAuth client, baked into the build so nobody has to
 * make one. From google-client.json beside package.json (gitignored, packed into
 * the app by electron-builder), else the "googleCalendar" block in package.json
 * (desktopClientId / desktopClientSecret; kept apart from "bell" so it never
 * reaches the page), or ZPOT_GOOGLE_DESKTOP_CLIENT_ID / _SECRET in the
 * environment for development. Google documents that an installed app's client
 * secret is not confidential, and its token endpoint still requires it.
 */
function builtInGoogleClient(): GoogleClient | null {
  type Baked = { desktopClientId?: string; desktopClientSecret?: string }
  let baked: Baked = {}
  try {
    baked = (require('../package.json') as { googleCalendar?: Baked }).googleCalendar ?? {}
  } catch {
    /* no package.json: env only */
  }
  try {
    const file = require('../google-client.json') as Baked
    if (file.desktopClientId) baked = file
  } catch {
    /* no google-client.json in this build */
  }
  const clientId = String(process.env.ZPOT_GOOGLE_DESKTOP_CLIENT_ID || baked.desktopClientId || '').trim()
  const clientSecret = String(process.env.ZPOT_GOOGLE_DESKTOP_CLIENT_SECRET || baked.desktopClientSecret || '').trim()
  return isClientId(clientId) ? { clientId, clientSecret } : null
}

/** Several Google accounts, each with its own refresh token (encrypted with the OS keychain). */
function readGoogle(): GoogleSaved | null {
  try {
    const raw = JSON.parse(fs.readFileSync(googleFile(), 'utf8'))
    if (!safeStorage.isEncryptionAvailable()) return null
    const dec = (b64: string) => safeStorage.decryptString(Buffer.from(b64, 'base64'))
    // 3.0 kept one account as { refresh }; 3.0.1 kept one client for the whole file.
    const list: { email?: string; refresh: string; clientId?: string; clientSecret?: string }[] = Array.isArray(raw.accounts)
      ? raw.accounts
      : raw.refresh
        ? [{ email: '', refresh: raw.refresh }]
        : []
    const accounts = list
      .map((a) => ({
        email: String(a.email || ''),
        refresh: dec(a.refresh),
        clientId: String(a.clientId || raw.clientId || ''),
        clientSecret: String(a.clientSecret ?? raw.clientSecret ?? ''),
      }))
      .filter((a) => a.refresh && a.clientId)
    return { accounts }
  } catch {
    return null
  }
}
function writeGoogle(g: GoogleSaved) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot store the Google sign-in securely.')
  if (!g.accounts.length) {
    fs.rmSync(googleFile(), { force: true })
    return
  }
  fs.writeFileSync(
    googleFile(),
    JSON.stringify({
      accounts: g.accounts.map((a) => ({
        email: a.email,
        clientId: a.clientId,
        clientSecret: a.clientSecret,
        refresh: safeStorage.encryptString(a.refresh).toString('base64'),
      })),
    }),
    { mode: 0o600 },
  )
}
/** The address inside the ID token Google's token endpoint just handed us over TLS. */
function emailFromIdToken(idToken: unknown): string {
  if (typeof idToken !== 'string') return ''
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] || '', 'base64url').toString('utf8')) as { email?: string }
    return payload.email || ''
  } catch {
    return ''
  }
}
async function googleEmail(accessToken: string): Promise<string> {
  const headers = { authorization: `Bearer ${accessToken}` }
  try {
    const r = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers })
    const j = (await r.json()) as { email?: string }
    if (j.email) return j.email
  } catch {
    /* fall through */
  }
  try {
    // The primary calendar's events list is titled with the account's address.
    const r = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1', { headers })
    const j = (await r.json()) as { summary?: string }
    return j.summary && j.summary.includes('@') ? j.summary : ''
  } catch {
    return ''
  }
}
async function googleTokenRequest(params: Record<string, string>) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  })
  const body = (await res.json().catch(() => ({}))) as Record<string, any>
  if (!res.ok) throw new Error(body.error_description || body.error || `Google answered ${res.status}`)
  return body
}

let googleSignIn: Promise<unknown> | null = null
function googleConnect({ clientId, clientSecret }: GoogleClient) {
  if (googleSignIn) return googleSignIn
  googleSignIn = new Promise((resolve, reject) => {
    const verifier = crypto.randomBytes(48).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const state = crypto.randomBytes(16).toString('hex')
    let redirect = ''
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      if (url.pathname !== '/oauth') {
        res.writeHead(404).end()
        return
      }
      const page = (msg: string) =>
        `<!doctype html><meta charset="utf-8"><title>Zpot</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh;color:#16191d"><div style="text-align:center"><h2>${msg}</h2><p>You can close this tab and go back to Zpot.</p></div></body>`
      const code = url.searchParams.get('code')
      if (url.searchParams.get('state') !== state || !code) {
        res.writeHead(400, { 'content-type': 'text/html' }).end(page('Google sign-in was cancelled.'))
        finish(new Error(url.searchParams.get('error') || 'Sign-in was cancelled.'))
        return
      }
      try {
        const tok = await googleTokenRequest({
          code,
          client_id: clientId,
          ...(clientSecret ? { client_secret: clientSecret } : {}),
          code_verifier: verifier,
          grant_type: 'authorization_code',
          redirect_uri: redirect,
        })
        if (!tok.refresh_token) throw new Error('Google did not return a refresh token. Remove Zpot from your Google account access and try again.')
        // Google's consent screen lets people untick the calendar permission.
        if (!String(tok.scope || '').includes('/auth/calendar.events'))
          throw new Error('Zpot needs the calendar permission. Connect again and leave the calendar events box ticked.')
        const email = emailFromIdToken(tok.id_token) || (await googleEmail(tok.access_token))
        const prev = readGoogle()
        const others = (prev?.accounts ?? []).filter((a) => a.email && a.email !== email)
        writeGoogle({ accounts: [...others, { email, refresh: tok.refresh_token, clientId, clientSecret }] })
        res.writeHead(200, { 'content-type': 'text/html' }).end(page('Zpot is connected to Google Calendar.'))
        finish(null, { accessToken: tok.access_token, expiresIn: tok.expires_in, email })
      } catch (e) {
        res.writeHead(500, { 'content-type': 'text/html' }).end(page('Could not finish signing in.'))
        finish(e as Error)
      }
    })
    const timer = setTimeout(() => finish(new Error('Sign-in timed out.')), 5 * 60_000)
    function finish(err: Error | null, value?: unknown) {
      clearTimeout(timer)
      server.close()
      googleSignIn = null
      if (err) reject(err)
      else resolve(value)
    }
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      redirect = `http://127.0.0.1:${port}/oauth`
      const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth')
      auth.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: 'code',
        scope: GOOGLE_SCOPE,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent select_account',
        state,
      }).toString()
      void shell.openExternal(auth.toString())
    })
  })
  return googleSignIn
}

function registerGoogleIpc() {
  ipcMain.handle('bell:google-connect', (_e, opts?: { clientId?: unknown; clientSecret?: unknown }) => {
    // An advanced override from Settings wins; otherwise Zpot's own client.
    const clientId = typeof opts?.clientId === 'string' ? opts.clientId.trim() : ''
    const clientSecret = typeof opts?.clientSecret === 'string' ? opts.clientSecret.trim() : ''
    if (clientId) {
      if (!isClientId(clientId)) throw new Error('That is not a Google OAuth client ID.')
      return googleConnect({ clientId, clientSecret })
    }
    const built = builtInGoogleClient()
    if (!built) throw new Error('Google Calendar is not set up in this build of Zpot yet. See GOOGLE_CALENDAR.md.')
    return googleConnect(built)
  })
  ipcMain.handle('bell:google-ready', () => !!builtInGoogleClient())
  ipcMain.handle('bell:google-accounts', () => (readGoogle()?.accounts ?? []).map((a) => a.email))
  ipcMain.handle('bell:google-token', async (_e, wanted?: unknown) => {
    const g = readGoogle()
    if (!g || !g.accounts.length) return null
    const email = typeof wanted === 'string' ? wanted : ''
    const acc = g.accounts.find((a) => a.email === email) ?? (email ? undefined : g.accounts[0]) ?? g.accounts.find((a) => !a.email)
    if (!acc) return null
    const tok = await googleTokenRequest({
      client_id: acc.clientId,
      ...(acc.clientSecret ? { client_secret: acc.clientSecret } : {}),
      refresh_token: acc.refresh,
      grant_type: 'refresh_token',
    })
    // Older saves did not record which account this was.
    if (!acc.email) {
      acc.email = await googleEmail(tok.access_token)
      if (acc.email) writeGoogle(g)
    }
    return { accessToken: tok.access_token, expiresIn: tok.expires_in, email: acc.email }
  })
  ipcMain.handle('bell:google-disconnect', async (_e, wanted?: unknown) => {
    const g = readGoogle()
    if (!g) return true
    const email = typeof wanted === 'string' ? wanted : null
    const gone = email === null ? g.accounts : g.accounts.filter((a) => a.email === email)
    writeGoogle({ ...g, accounts: email === null ? [] : g.accounts.filter((a) => a.email !== email) })
    for (const a of gone) {
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: a.refresh }).toString(),
      }).catch(() => undefined)
    }
    return true
  })
}
