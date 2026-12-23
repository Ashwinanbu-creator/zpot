import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'

// A real free port: the server logs the port it was *given*, so PORT=0 would
// make this test connect to port 0.
const port = await new Promise((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address(); probe.close(() => resolve(port))
  })
})

const hostKey = randomBytes(32).toString('hex')
const child = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, BELL_DB_PATH: ':memory:', PORT: String(port), NODE_ENV: 'production', BELL_REQUIRE_HOST_KEY: '1', BELL_TRUST_PROXY: '1',
    LIVEKIT_API_KEY: 'deployment-test', LIVEKIT_API_SECRET: randomBytes(32).toString('hex'),
    LIVEKIT_PUBLIC_URL: 'wss://example.invalid', BELL_HOST_KEY: hostKey },
  stdio: ['ignore', 'pipe', 'pipe'],
})
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timed out')), 5000)
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Server exited before startup')) })
    child.stdout.on('data', (chunk) => {
      if (/token service on/.test(String(chunk))) { clearTimeout(timer); resolve(`http://127.0.0.1:${port}`) }
    })
  })
  const page = await fetch(`${base}/?code=WEB123`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
  assert.match(page.headers.get('link'), /example\.invalid.*preconnect/)
  assert.equal((await (await fetch(base + '/health')).json()).store, 'sqlite')
  const html = await page.text()
  const asset = html.match(/src="([^"]+\.js)"/)[1]
  assert.equal((await fetch(new URL(asset, base))).status, 200)
  for (const path of ['/server/index.js', '/.env', '/package.json', '/..%2fserver%2findex.js']) {
    assert.equal((await fetch(`${base}${path}`)).status, 404, path)
  }
  let clients = 0
  const post = (path, body) => fetch(`${base}${path}`, {
    // A distinct client per call, so the test measures each rule rather than the create rate limit.
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++clients}` }, body: JSON.stringify(body),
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
  const preview = await (await fetch(`${base}/meetings/WEB123?preview=1`)).json()
  assert.equal(preview.className, lookup.className)
  assert.equal(preview.url, session.url)
  assert.equal(preview.people, undefined)
  assert.equal(typeof lookup.people, 'number')
  assert.equal(preview.hostSecret, undefined)
  const joined = await post('/join', { code: 'WEB123', name: 'Test Guest', email: 'guest@example.com' })
  assert.equal(joined.status, 200)
  const participant = await joined.json()
  assert.equal(participant.role, 'joinee')
  assert.equal(participant.hostSecret, undefined)
  const claims = JSON.parse(Buffer.from(participant.token.split('.')[1], 'base64url').toString())
  assert.ok(!JSON.stringify(claims).includes('guest@example.com'))
  assert.equal((await post('/roster', { room: session.room, hostSecret: 'wrong' })).status, 403)

  // Meeting rooms: knowing the code lets you join, never host.
  const made = await (await post('/rooms', { name: 'Room test', hostKey })).json()
  assert.ok(made.roomKey, 'room creation returns an owner key')
  const asHost = (extra) => post('/meetings', { ...host, code: made.code, hostKey, ...extra })
  assert.equal((await asHost({})).status, 403, 'room opened as host without its key')
  assert.equal((await asHost({ roomKey: 'f'.repeat(32) })).status, 403, 'room opened with a wrong key')
  assert.equal((await asHost({ roomKey: made.roomKey })).status, 200, 'owner opens room')
  assert.equal((await post('/join', { code: made.code, name: 'Guest', email: 'g2@example.com' })).status, 200)

  // Fifty students, one public IP. Test both code formats and unique tokens.
  for (const [index, code] of [host.code, made.code].entries()) {
    const headers = { 'x-forwarded-for': '192.0.2.' + (50 + index), 'content-type': 'application/json' }
    const students = await Promise.all(Array.from({ length: 50 }, async (_, i) => {
      const check = await fetch(base + '/meetings/' + code + '?preview=1', { headers })
      assert.equal(check.status, 200)
      await check.json()
      const response = await fetch(base + '/join', {
        method: 'POST', headers, body: JSON.stringify({ code, name: 'Guest ' + i }),
      })
      assert.equal(response.status, 200)
      const guest = await response.json()
      assert.equal(guest.role, 'joinee')
      assert.ok(guest.token && !guest.hostSecret)
      return guest.identity
    }))
    assert.equal(new Set(students).size, 50)
  }
  console.log('PASS: 50 concurrent guest previews and joins per shared IP for both code formats')

  const shared = { 'x-forwarded-for': '192.0.2.70', 'content-type': 'application/json' }
  const invalid = code => fetch(base + '/join', {
    method: 'POST', headers: shared, body: JSON.stringify({ code, name: 'Test' }),
  })
  for (let i = 0; i < 5; i++) assert.equal((await invalid(String(i))).status, 400)
  assert.equal((await invalid('5')).status, 429)
  const repeated = await Promise.all(Array.from({ length: 110 }, () => invalid('0')))
  assert.ok(repeated.some(r => r.status === 429), 'same-code traffic must remain bounded')

  // Rate limit cannot be dodged with a forged X-Forwarded-For.
  let limited = false
  for (let i = 0; i < 15 && !limited; i++) {
    const r = await fetch(`${base}/meetings/ZZZZZ${i}`, { headers: { 'x-forwarded-for': `198.51.100.${i}, 192.0.2.9` } })
    limited = r.status === 429
  }
  assert.ok(limited, 'forged X-Forwarded-For bypassed the lookup rate limit')

  console.log('PASS: website assets, private-file isolation, host authentication, join links, participant tokens, roster protection, room keys and rate limiting')
} finally {
  if (child.exitCode === null) { child.kill(); await once(child, 'exit') }
}
