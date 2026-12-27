/**
 * Deploys the AppSail without losing the secrets.
 *
 * `catalyst deploy` REPLACES the AppSail's environment with whatever
 * app-config.json lists — it does not merge. So environment variables typed
 * into the Catalyst console survive exactly until the next deploy, and then the
 * token service exits at startup because BELL_HOST_KEY is gone and the whole
 * site returns 503. That is not a hypothetical; it is how this deployment went
 * down the first time it was updated.
 *
 * Putting the secrets in app-config.json would fix it and commit them to the
 * repo, which is worse. So they live in server/.env.deploy, which is
 * gitignored, and are merged in only for the length of the deploy. The restore
 * is in a finally block: an interrupted deploy must not leave a host key
 * sitting in a tracked file.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const configPath = path.join(root, 'server', 'app-config.json')
// AppSail uploads one folder. Stage only the server code and its packages, so
// server/.env.deploy, the local SQLite data and old builds never leave this Mac.
const stagedDir = path.join(root, 'catalyst-appsail')
const stagedConfig = path.join(stagedDir, 'app-config.json')
const SERVER_FILES = ['index.js', 'account.js', 'catalyst.js', 'store.js', 'static.js', 'package.json', 'package-lock.json']
const secretsPath = path.join(root, 'server', '.env.deploy')

if (!existsSync(secretsPath)) {
  console.error('[zpot] server/.env.deploy is missing.')
  console.error('[zpot]   cp server/.env.deploy.example server/.env.deploy')
  console.error('[zpot] then fill in BELL_HOST_KEY and the two LiveKit values.')
  process.exit(1)
}

/** KEY=VALUE lines. Values are never printed — only key names. */
function parseEnv(text) {
  const out = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq < 1) continue
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
    if (value) out[key] = value
  }
  return out
}

const secrets = parseEnv(await readFile(secretsPath, 'utf8'))

/** Read once up front so the LiveKit URL is available to the check below. */
const config_preview = JSON.parse(await readFile(configPath, 'utf8'))

const REQUIRED = ['BELL_HOST_KEY', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'ZPOT_SESSION_SECRET']
const missing = REQUIRED.filter((key) => !secrets[key])
if (missing.length) {
  console.error(`[zpot] server/.env.deploy is missing a value for: ${missing.join(', ')}`)
  console.error('[zpot] Without BELL_HOST_KEY the service exits at startup and the site returns 503.')
  process.exit(1)
}

/**
 * Check the LiveKit pair before deploying, not after.
 *
 * A key and secret only work together. Change one and leave the other and
 * LiveKit answers 401 "invalid token" — but nothing fails until a host presses
 * Start the class and gets "The meeting server would not open a room", which
 * looks like a Bell bug and is not one. Ten seconds here saves a deploy, a
 * restart and a confused host.
 *
 * Non-fatal if the SDK cannot be loaded: a missing node_modules should not
 * block a deploy that would otherwise work.
 */
async function livekitPairWorks(url, key, secret) {
  let RoomServiceClient
  try {
    const sdk = await import(
      new URL('server/node_modules/livekit-server-sdk/dist/index.js', `file://${root}/`).href
    )
    RoomServiceClient = sdk.RoomServiceClient
  } catch {
    console.log('[zpot] livekit-server-sdk not installed locally; skipping the credential check')
    return true
  }
  try {
    await new RoomServiceClient(url.replace(/^ws/, 'http'), key, secret).listRooms()
    return true
  } catch (err) {
    console.error(`[zpot] LiveKit rejected these credentials: ${err?.message ?? err}`)
    console.error('[zpot] The API key and secret must come from the SAME key in LiveKit Cloud.')
    console.error('[zpot] Settings -> API keys -> create a key, then copy BOTH lines of its')
    console.error('[zpot] "Environment variables" block into server/.env.deploy.')
    return false
  }
}

const livekitUrl = config_preview.env_variables?.LIVEKIT_PUBLIC_URL
if (livekitUrl) {
  const ok = await livekitPairWorks(livekitUrl, secrets.LIVEKIT_API_KEY, secrets.LIVEKIT_API_SECRET)
  if (!ok) process.exit(1)
  console.log('[zpot] LiveKit accepted the credentials')
}

const config = JSON.parse(await readFile(configPath, 'utf8'))

// Committed config first, secrets layered on: LIVEKIT_PUBLIC_URL and
// BELL_TRUST_PROXY stay under version control where they can be reviewed.
config.env_variables = { ...config.env_variables, ...secrets }

const only = process.env.CATALYST_ONLY || 'client,appsail:zpot'
if (only.includes('appsail')) {
  rmSync(stagedDir, { recursive: true, force: true })
  mkdirSync(stagedDir, { recursive: true })
  for (const file of SERVER_FILES) cpSync(path.join(root, 'server', file), path.join(stagedDir, file))
  const install = spawnSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: stagedDir, stdio: 'inherit' })
  if (install.status !== 0) { console.error('[zpot] npm ci failed in the staged bundle'); process.exit(1) }
  console.log(`[zpot] deploying with env: ${Object.keys(config.env_variables).sort().join(', ')}`)
}

const bin = process.env.CATALYST_BIN || (existsSync(path.join(process.env.HOME || '', '.catalyst-cli/bin/catalyst')) ? path.join(process.env.HOME, '.catalyst-cli/bin/catalyst') : 'catalyst')
let code = 1
/**
 * The staged app-config.json holds the secrets for the length of the deploy
 * only. Removed synchronously on every way out, Ctrl-C included.
 */
let cleaned = false
const cleanNow = () => {
  if (cleaned) return
  cleaned = true
  rmSync(stagedConfig, { force: true })
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    cleanNow()
    process.exit(130)
  })
}
process.on('exit', cleanNow)
try {
  if (only.includes('appsail')) writeFileSync(stagedConfig, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
  code = await new Promise((resolve) => {
    spawn(bin, ['deploy', '--only', only], { cwd: root, stdio: 'inherit' })
      .on('error', (err) => {
        console.error(`[zpot] could not run "${bin}": ${err.message}`)
        resolve(1)
      })
      .on('close', resolve)
  })
} finally {
  cleanNow()
}

process.exit(code)
