/**
 * Zpot's own updater for macOS.
 *
 * electron-updater hands the downloaded zip to Squirrel.Mac, which reads the
 * whole update into memory. Zpot carries its subtitle models inside the app,
 * so an update is well over a gigabyte and Squirrel crashed the app partway
 * (seen 2026-12-27: EXC_BREAKPOINT growing a CFData buffer). This does the
 * same job with everything streamed to disk:
 *
 *   1. read latest-mac.yml from the newest GitHub release,
 *   2. download Zpot-mac-arm64.zip in the background and check its sha512,
 *   3. unpack it next to the installed app and check the new app is signed by
 *      the same certificate as this one (the designated requirement), so a
 *      tampered download is refused and macOS keeps the camera, microphone and
 *      screen recording grants,
 *   4. swap the new app in once Zpot has quit: when the person quits anyway,
 *      or straight away from the Restart button.
 *
 * Nothing interrupts a call: the swap only ever happens after Zpot has exited.
 */
import { app, net } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Where release files are read from. ZPOT_UPDATE_FEED is for testing against a local copy. */
const FEED = (process.env.ZPOT_UPDATE_FEED || 'https://github.com/Ashwinanbu-creator/zpot/releases').replace(/\/$/, '')
const isGitHub = FEED.startsWith('https://github.com/')
const feedUrl = () => (isGitHub ? `${FEED}/latest/download/latest-mac.yml` : `${FEED}/latest-mac.yml`)
const fileUrl = (version: string, name: string) =>
  isGitHub ? `${FEED}/download/v${version}/${name}` : `${FEED}/${name}`

export type MacUpdateState = {
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'error'
  version?: string
  percent?: number
  message?: string
}

type Feed = { version: string; path: string; sha512: string; size?: number }

function parseFeed(text: string): Feed {
  const top = (key: string) => text.match(new RegExp(`^${key}:\\s*'?([^'\\n]+)'?\\s*$`, 'm'))?.[1]?.trim()
  const version = top('version')
  const file = top('path')
  const sha512 = top('sha512')
  if (!version || !file || !sha512) throw new Error('latest-mac.yml is missing version, path or sha512')
  // The size listed under files: for this path, used for the progress bar.
  const block = text.split(/\n\s*-\s+url:\s*/).find((b) => b.startsWith(file))
  const size = Number(block?.match(/size:\s*(\d+)/)?.[1]) || undefined
  return { version, path: file, sha512, size }
}

/** a > b for plain x.y.z versions. */
function newer(a: string, b: string) {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0)
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

export function createMacUpdater(onState: (state: MacUpdateState) => void) {
  // .../Zpot.app/Contents/MacOS/Zpot -> .../Zpot.app
  const appPath = path.resolve(app.getPath('exe'), '..', '..', '..')
  const parent = path.dirname(appPath)
  const cacheDir = path.join(app.getPath('home'), 'Library', 'Caches', 'zpot-updater')
  // Unpacked next to the app so the final swap is a rename on the same disk.
  const stageDir = path.join(parent, '.zpot-update')
  let state: MacUpdateState = { status: 'idle' }
  let busy = false
  let ready: { version: string; app: string } | null = null
  let installing = false

  const set = (next: MacUpdateState) => { state = next; onState(next) }
  // Electron's fs treats app.asar files as folders, which breaks deleting an
  // app bundle from in here. The system rm sees plain files.
  const remove = (target: string) => run('/bin/rm', ['-rf', target]).then(() => undefined)

  /** sha512 of a file already on disk, to reuse a download that finished earlier. */
  const hashOf = (file: string) => new Promise<string>((resolve, reject) => {
    const hash = createHash('sha512')
    createReadStream(file).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('base64'))).on('error', reject)
  })

  async function download(url: string, dest: string, expected: Feed) {
    const res = await net.fetch(url, { cache: 'no-store' })
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`)
    const total = Number(res.headers.get('content-length')) || expected.size || 0
    const hash = createHash('sha512')
    let got = 0
    let shown = -1
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk)
        got += chunk.length
        const percent = total ? Math.floor((got / total) * 100) : 0
        if (percent !== shown) { shown = percent; set({ status: 'downloading', version: expected.version, percent }) }
        done(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(res.body as never), meter, createWriteStream(dest))
    if (hash.digest('base64') !== expected.sha512) throw new Error('the downloaded update does not match its checksum')
  }

  /** The new app must carry this app's identity, or macOS would treat it as a stranger. */
  async function verify(newApp: string, version: string) {
    // `codesign -d -r-` writes the requirement to stdout (and other details to stderr).
    const { stdout: req, stderr: info } = await run('codesign', ['-d', '-r-', appPath])
    const requirement = `${req}\n${info}`.match(/designated => (.+)/)?.[1]?.trim()
    if (!requirement) throw new Error('this copy of Zpot has no designated requirement to compare against')
    await run('codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, newApp])
    const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(newApp, 'Contents', 'Info.plist')])
    if (stdout.trim() !== version) throw new Error(`the update says ${version} but the app inside is ${stdout.trim()}`)
  }

  async function check() {
    if (busy || ready || installing) return
    busy = true
    try {
      set({ status: 'checking' })
      const res = await net.fetch(feedUrl(), { cache: 'no-store' })
      if (res.status === 404) { set({ status: 'idle' }); return } // no release published yet
      if (!res.ok) throw new Error(`update check failed: HTTP ${res.status}`)
      const feed = parseFeed(await res.text())
      if (!newer(feed.version, app.getVersion())) { set({ status: 'idle' }); return }

      // Swapping needs write access where the app lives (e.g. ~/Applications,
      // or /Applications for an admin). Without it, say so rather than
      // downloading a gigabyte that can never be installed.
      try { await fs.access(parent, fs.constants.W_OK) } catch {
        set({ status: 'error', version: feed.version, message: `Zpot ${feed.version} is out, but this copy is in a folder Zpot cannot write to. Download it from the website.` })
        return
      }

      await fs.mkdir(cacheDir, { recursive: true })
      const zip = path.join(cacheDir, `Zpot-${feed.version}.zip`)
      const haveIt = existsSync(zip) && (await hashOf(zip).catch(() => '')) === feed.sha512
      if (!haveIt) {
        set({ status: 'downloading', version: feed.version, percent: 0 })
        await download(fileUrl(feed.version, feed.path), zip, feed)
      }

      await remove(stageDir)
      await fs.mkdir(stageDir, { recursive: true })
      await run('ditto', ['-x', '-k', zip, stageDir])
      const newApp = path.join(stageDir, path.basename(appPath))
      if (!existsSync(newApp)) throw new Error(`the update has no ${path.basename(appPath)} inside`)
      await verify(newApp, feed.version)
      await remove(zip)

      ready = { version: feed.version, app: newApp }
      set({ status: 'ready', version: feed.version })
    } catch (err) {
      console.error('[zpot] update failed:', err)
      await remove(stageDir).catch(() => undefined)
      set({ status: 'error', message: err instanceof Error ? err.message : String(err) })
    } finally {
      busy = false
    }
  }

  /**
   * Hand the swap to a small shell script that waits for this process to end,
   * moves the old app aside, moves the new one in (putting the old one back if
   * that fails) and, for Restart now, opens Zpot again.
   */
  function scheduleSwap(relaunch: boolean) {
    if (!ready || installing) return false
    installing = true
    const backup = path.join(parent, `.zpot-old-${Date.now()}.app`)
    const script = [
      'while kill -0 "$PID" 2>/dev/null; do sleep 0.3; done',
      'if mv "$APP" "$BACKUP"; then',
      '  if mv "$NEW" "$APP"; then rm -rf "$BACKUP"; else mv "$BACKUP" "$APP"; fi',
      'fi',
      'rm -rf "$STAGE"',
      '[ "$RELAUNCH" = 1 ] && open "$APP"',
      'exit 0',
    ].join('\n')
    const child = spawn('/bin/sh', ['-c', script], {
      detached: true,
      stdio: 'ignore',
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', PID: String(process.pid), APP: appPath, NEW: ready.app, BACKUP: backup, STAGE: stageDir, RELAUNCH: relaunch ? '1' : '0' },
    })
    child.unref()
    return true
  }

  return {
    start() {
      if (!app.isPackaged) return
      // Updates are swapped in only after Zpot exits, whichever way it quits.
      app.on('will-quit', () => { scheduleSwap(false) })
      setTimeout(check, 10_000)
      // Twice-ish a day keeps downloads away from live classes.
      setInterval(check, 4 * 60 * 60 * 1000)
    },
    state: () => state,
    /** Restart now: swap in the downloaded version and open it again. */
    installNow() {
      if (scheduleSwap(true)) app.quit()
    },
  }
}
