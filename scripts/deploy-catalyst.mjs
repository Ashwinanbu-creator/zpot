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
import { existsSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const configPath = path.join(root, 'server', 'app-config.json')
const secretsPath = path.join(root, 'server', '.env.deploy')

if (!existsSync(secretsPath)) {
  console.error('[bell] server/.env.deploy is missing.')
  console.error('[bell]   cp server/.env.deploy.example server/.env.deploy')
  console.error('[bell] then fill in BELL_HOST_KEY and the two LiveKit values.')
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

const REQUIRED = ['BELL_HOST_KEY', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']
const missing = REQUIRED.filter((key) => !secrets[key])
if (missing.length) {
  console.error(`[bell] server/.env.deploy is missing a value for: ${missing.join(', ')}`)
  console.error('[bell] Without BELL_HOST_KEY the service exits at startup and the site returns 503.')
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
    console.log('[bell] livekit-server-sdk not installed locally; skipping the credential check')
    return true
  }
  try {
    await new RoomServiceClient(url.replace(/^ws/, 'http'), key, secret).listRooms()
    return true
  } catch (err) {
    console.error(`[bell] LiveKit rejected these credentials: ${err?.message ?? err}`)
    console.error('[bell] The API key and secret must come from the SAME key in LiveKit Cloud.')
    console.error('[bell] Settings -> API keys -> create a key, then copy BOTH lines of its')
    console.error('[bell] "Environment variables" block into server/.env.deploy.')
    return false
  }
}

const livekitUrl = config_preview.env_variables?.LIVEKIT_PUBLIC_URL
if (livekitUrl) {
  const ok = await livekitPairWorks(livekitUrl, secrets.LIVEKIT_API_KEY, secrets.LIVEKIT_API_SECRET)
  if (!ok) process.exit(1)
  console.log('[bell] LiveKit accepted the credentials')
}

const pristine = await readFile(configPath, 'utf8')
const config = JSON.parse(pristine)

// Committed config first, secrets layered on: LIVEKIT_PUBLIC_URL and
// BELL_TRUST_PROXY stay under version control where they can be reviewed.
config.env_variables = { ...config.env_variables, ...secrets }

console.log(`[bell] deploying with env: ${Object.keys(config.env_variables).sort().join(', ')}`)

const bin = process.env.CATALYST_BIN || 'catalyst'
let code = 1
/**
 * `finally` below does not run when the process is killed by a signal — Ctrl-C
 * included — which would leave the LiveKit secret in a file git tracks. Restore
 * synchronously on every way out.
 */
let restored = false
const restoreNow = () => {
  if (restored) return
  restored = true
  writeFileSync(configPath, pristine)
  console.log('[bell] app-config.json restored to its committed, secret-free form')
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    restoreNow()
    process.exit(130)
  })
}
process.on('exit', restoreNow)
try {
  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n')
  code = await new Promise((resolve) => {
    spawn(bin, ['deploy', '--only', 'appsail:bell'], { cwd: root, stdio: 'inherit' })
      .on('error', (err) => {
        console.error(`[bell] could not run "${bin}": ${err.message}`)
        console.error('[bell] Set CATALYST_BIN to the Catalyst CLI path if it is not on PATH.')
        resolve(1)
      })
      .on('close', resolve)
  })
} finally {
  // Always, including on a crash or Ctrl-C: the secrets must not be left behind
  // in a file git is watching.
  restoreNow()
}

process.exit(code)
