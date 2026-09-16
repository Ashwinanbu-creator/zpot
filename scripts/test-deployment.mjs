import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'

const hostKey = randomBytes(32).toString('hex')
const child = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: '0', NODE_ENV: 'production',
    LIVEKIT_API_KEY: 'deployment-test', LIVEKIT_API_SECRET: randomBytes(32).toString('hex'),
    LIVEKIT_PUBLIC_URL: 'wss://example.invalid', BELL_HOST_KEY: hostKey },
  stdio: ['ignore', 'pipe', 'pipe'],
})
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timed out')), 5000)
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Server exited before startup')) })
    child.stdout.on('data', (chunk) => {
      const port = String(chunk).match(/http:\/\/0\.0\.0\.0:(\d+)/)?.[1]
      if (port) { clearTimeout(timer); resolve(`http://localhost:${port}`) }
    })
  })
  const page = await fetch(`${base}/?code=WEB123`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
  const html = await page.text()
  const asset = html.match(/src="([^"]+\.js)"/)[1]
  assert.equal((await fetch(new URL(asset, base))).status, 200)
  for (const path of ['/server/index.js', '/.env', '/package.json', '/..%2fserver%2findex.js']) {
    assert.equal((await fetch(`${base}${path}`)).status, 404, path)
  }
  const post = (path, body) => fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const host = { code: 'WEB123', className: 'Browser test', name: 'Test Host', email: 'host@example.com' }
  assert.equal((await post('/meetings', { ...host, hostKey: 'wrong' })).status, 403)
  const opened = await post('/meetings', { ...host, hostKey })
  assert.equal(opened.status, 200)
  const session = await opened.json()
  assert.equal(session.role, 'host')
  assert.ok(session.hostSecret)
  const lookup = await (await fetch(`${base}/meetings/WEB123`)).json()
  assert.equal(lookup.className, 'Browser test')
  const joined = await post('/join', { code: 'WEB123', name: 'Test Guest', email: 'guest@example.com' })
  assert.equal(joined.status, 200)
  const participant = await joined.json()
  assert.equal(participant.role, 'joinee')
  assert.equal(participant.hostSecret, undefined)
  const claims = JSON.parse(Buffer.from(participant.token.split('.')[1], 'base64url').toString())
  assert.ok(!JSON.stringify(claims).includes('guest@example.com'))
  assert.equal((await post('/roster', { room: session.room, hostSecret: 'wrong' })).status, 403)
  console.log('PASS: website assets, private-file isolation, host authentication, join links, participant tokens and roster protection')
} finally {
  if (child.exitCode === null) { child.kill(); await once(child, 'exit') }
}
