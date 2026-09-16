import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeTheme,
  session,
  shell,
  systemPreferences,
} from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

const isDev = !app.isPackaged
let win: BrowserWindow | null = null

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
}

const BUILT_IN_CONFIG: BellConfig = {
  livekitUrl: 'ws://localhost:7880',
  // Base URL of the Bell token service; the app appends /meetings, /join, etc.
  tokenEndpoint: 'http://localhost:8787',
  defaultClassName: 'Booking reading class',
  // Matches run.sh's development default, so a fresh checkout hosts with no
  // setup. A real deployment overrides it in config.json or BELL_HOST_KEY.
  hostKey: 'letmein',
  emailDomain: '',
  // {q} is replaced with the URL-encoded query.
  searchEngines: [
    { id: 'google', label: 'Google', url: 'https://www.google.com/search?q={q}' },
    { id: 'ulaa', label: 'Ulaa', url: 'https://ulaa.com/search?q={q}' },
  ],
  workspaceBitrate: 3_000_000,
  workspaceFps: 30,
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
  fs.mkdirSync(bellDir(), { recursive: true })
  fs.writeFileSync(profilePath(), JSON.stringify(next, null, 2), 'utf8')
  return next
}

function loadConfig(): BellConfig {
  let fromDisk: Partial<BellConfig> = {}
  try {
    const p = userConfigPath()
    if (fs.existsSync(p)) fromDisk = JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch (err) {
    console.error('[bell] could not read config.json:', err)
  }
  const merged: BellConfig = { ...DEFAULT_CONFIG, ...fromDisk }
  if (process.env.BELL_LIVEKIT_URL) merged.livekitUrl = process.env.BELL_LIVEKIT_URL
  if (process.env.BELL_TOKEN_ENDPOINT) merged.tokenEndpoint = process.env.BELL_TOKEN_ENDPOINT
  if (process.env.BELL_CLASS_NAME) merged.defaultClassName = process.env.BELL_CLASS_NAME
  if (process.env.BELL_HOST_KEY) merged.hostKey = process.env.BELL_HOST_KEY
  if (process.env.BELL_EMAIL_DOMAIN) merged.emailDomain = process.env.BELL_EMAIL_DOMAIN
  // Tolerate a trailing /token from an older config file.
  merged.tokenEndpoint = merged.tokenEndpoint.replace(/\/+$/, '').replace(/\/token$/, '')
  return merged
}

/* ------------------------------------------------------------------ *
 * Chromium switches
 * ------------------------------------------------------------------ */

// Bell is a video app; prefer the discrete GPU on Macs that have one, and keep
// the media keys with the system rather than swallowing them.
app.commandLine.appendSwitch('force_high_performance_gpu')
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling')

/* ------------------------------------------------------------------ *
 * Window
 * ------------------------------------------------------------------ */

// Google (and most sites) refuse to render for a UA containing "Electron".
const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    backgroundColor: '#151922',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true, // the host workspace is a <webview>
      backgroundThrottling: false, // never freeze the composite loop
    },
  })

  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => {
    win = null
  })

  // Anything that tries to open a new window goes to the real browser instead,
  // so the shared workspace can never be hijacked by a popup.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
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
          'Content-Security-Policy': [
            "default-src 'self'; " +
              "script-src 'self'; " +
              "style-src 'self' 'unsafe-inline'; " +
              'img-src \'self\' data: blob:; ' +
              "media-src 'self' blob: mediastream:; " +
              'connect-src \'self\' ws: wss: http: https:; ' +
              "frame-src 'none'; " +
              "object-src 'none'",
          ],
        },
      })
    })
  }

  ses.setPermissionRequestHandler((_wc, permission, callback) => {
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

  ses.setPermissionCheckHandler((_wc, permission) =>
    ['media', 'display-capture', 'clipboard-read', 'fullscreen'].includes(permission),
  )

  // getDisplayMedia() from the renderer must resolve to *our own window*, with
  // no system picker — the host is sharing the Bell workspace, not an arbitrary
  // screen. We crop to the workspace rect on the canvas side.
  ses.setDisplayMediaRequestHandler(
    async (_request, callback) => {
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
        callback({ video: source })
      } catch (err) {
        console.error('[bell] display media request failed:', err)
        callback({})
      }
    },
    { useSystemPicker: false },
  )

  // The workspace <webview> gets its own persistent partition so the host can
  // stay signed in to Google/Ulaa across meetings without touching app state.
  const workspace = session.fromPartition('persist:bell-workspace')
  workspace.setUserAgent(CHROME_UA)
  workspace.setPermissionRequestHandler((_wc, permission, callback) => {
    // The shared workspace never needs the camera or mic.
    callback(['fullscreen', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission))
  })
}

async function requestMediaAccess() {
  if (process.platform !== 'darwin') return { camera: 'granted', microphone: 'granted', screen: 'granted' }
  const camera = systemPreferences.getMediaAccessStatus('camera')
  const microphone = systemPreferences.getMediaAccessStatus('microphone')
  if (camera !== 'granted') await systemPreferences.askForMediaAccess('camera')
  if (microphone !== 'granted') await systemPreferences.askForMediaAccess('microphone')
  return {
    camera: systemPreferences.getMediaAccessStatus('camera'),
    microphone: systemPreferences.getMediaAccessStatus('microphone'),
    // macOS gives no prompt API for screen recording — it is granted in
    // System Settings › Privacy & Security › Screen Recording.
    screen: systemPreferences.getMediaAccessStatus('screen'),
  }
}

/* ------------------------------------------------------------------ *
 * IPC
 * ------------------------------------------------------------------ */

function wireIpc() {
  ipcMain.handle('bell:get-config', () => loadConfig())

  ipcMain.handle('bell:save-config', (_e, patch: Partial<BellConfig>) => {
    const next = { ...loadConfig(), ...patch }
    fs.mkdirSync(path.dirname(userConfigPath()), { recursive: true })
    fs.writeFileSync(userConfigPath(), JSON.stringify(next, null, 2), 'utf8')
    return next
  })

  ipcMain.handle('bell:get-profile', () => loadProfile())
  ipcMain.handle('bell:save-profile', (_e, profile: { name: string; email: string }) =>
    saveProfile(profile),
  )
  ipcMain.handle('bell:clear-profile', () => clearProfile())

  ipcMain.handle('bell:request-media-access', () => requestMediaAccess())

  ipcMain.handle('bell:screen-permission', () =>
    process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
  )

  ipcMain.handle('bell:open-screen-settings', () => {
    if (process.platform !== 'darwin') return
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

  ipcMain.handle('bell:app-info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    userDataPath: app.getPath('userData'),
    isPackaged: app.isPackaged,
    // What macOS calls us in Privacy & Security. Running from `npm run dev` the
    // binary is Electron's own, so the Screen Recording list shows "Electron"
    // and not "Bell" — the single most confusing thing about setting this up.
    permissionName: app.isPackaged ? 'Bell' : 'Electron',
  }))

  ipcMain.on('bell:set-fullscreen', (_e, value: boolean) => win?.setFullScreen(value))
  ipcMain.on('bell:quit', () => app.quit())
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
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
