/**
 * A launch carrying BELL_* must never write those values into config.json.
 *
 * This is a regression test for a real incident: a development run with
 * BELL_TOKEN_ENDPOINT=http://localhost:8787, plus one unrelated click that
 * saved a caption language, wrote localhost into a real install's config.json.
 * Every later launch — no environment variable in sight — read it back and
 * refused to start a class, with nothing on screen to explain why.
 *
 * It drives the real app, because the bug lived in the seam between two real
 * functions and a re-implementation of them here would have passed all along.
 *
 * **It writes to the real ~/Library/Application Support/Bell/config.json, and
 * restores it afterwards.** That is not laziness: on macOS Electron resolves
 * appData through NSHomeDirectory, which ignores $HOME, so the config path
 * cannot be redirected from outside the app. The snapshot below is taken before
 * the app starts and put back in a finally block, including if the assertions
 * throw.
 *
 *   node scripts/test-config-persistence.mjs          (needs vite on :5173)
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const APP = path.resolve(import.meta.dirname, '..')
const CFG = path.join(os.homedir(), 'Library', 'Application Support', 'Bell', 'config.json')
const OVERRIDE_ENDPOINT = 'http://localhost:9999'
const OVERRIDE_KEY = 'host-key-from-env'
const PORT = 9412

if (!fs.existsSync(CFG)) {
  console.error(`no config at ${CFG} — run Bell once first`)
  process.exit(1)
}
const snapshot = fs.readFileSync(CFG, 'utf8')
const before = JSON.parse(snapshot)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function rendererSocket() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      // The app window, not a webview guest or a devtools page.
      const page = list.find(
        (t) => t.type === 'page' && t.webSocketDebuggerUrl && t.url.includes('5173'),
      )
      if (page) return page.webSocketDebuggerUrl
    } catch {}
    await sleep(500)
  }
  throw new Error('renderer never appeared (is vite running on :5173?)')
}

function evaluate(url, expression) {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(url)
    sock.addEventListener('open', () =>
      sock.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true },
      })),
    )
    sock.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id === 1) { sock.close(); resolve(msg.result?.result?.value) }
    })
    sock.addEventListener('error', () => reject(new Error('devtools socket error')))
    setTimeout(() => { sock.close(); reject(new Error('eval timed out')) }, 20000)
  })
}

const fail = []
let child = null
try {
  child = spawn(path.join(APP, 'node_modules/.bin/electron'), ['.', `--remote-debugging-port=${PORT}`], {
    cwd: APP,
    env: {
      ...process.env,
      BELL_TOKEN_ENDPOINT: OVERRIDE_ENDPOINT,
      BELL_HOST_KEY: OVERRIDE_KEY,
      BELL_MULTI: '1',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  })

  const ws = await rendererSocket()

  // The preload bridge lands a moment after the page does.
  let live = {}
  for (let i = 0; i < 40; i++) {
    live = (await evaluate(ws, 'window.bell ? window.bell.getConfig() : null')) ?? {}
    if (live.tokenEndpoint) break
    await sleep(500)
  }
  console.log('this run sees   :', live.tokenEndpoint)
  if (live.tokenEndpoint !== OVERRIDE_ENDPOINT) {
    fail.push('the override did not reach the running app — test proves nothing')
  }

  // Any save at all is enough; it is the *base* of the merge that was wrong.
  await evaluate(ws, "window.bell.saveConfig({ captionsLang: 'ta-IN' })")
  await sleep(300)

  const after = JSON.parse(fs.readFileSync(CFG, 'utf8'))
  console.log('config.json has :', after.tokenEndpoint)
  console.log('patch saved     :', after.captionsLang === 'ta-IN')

  if (after.tokenEndpoint !== before.tokenEndpoint) {
    fail.push(`tokenEndpoint changed: ${before.tokenEndpoint} -> ${after.tokenEndpoint}`)
  }
  if (after.hostKey === OVERRIDE_KEY) fail.push('BELL_HOST_KEY leaked to disk')
  if (after.captionsLang !== 'ta-IN') fail.push('the patch itself was not saved')
} catch (err) {
  fail.push(String(err))
} finally {
  child?.kill('SIGKILL')
  // Always, including on a thrown assertion: leave the machine as we found it.
  fs.writeFileSync(CFG, snapshot, 'utf8')
}

console.log(fail.length ? '\nFAIL\n  ' + fail.join('\n  ') : '\nPASS — overrides stayed in the process')
process.exit(fail.length ? 1 : 0)
