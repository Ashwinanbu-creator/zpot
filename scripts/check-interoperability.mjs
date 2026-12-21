import { randomInt } from 'node:crypto'

const base = process.argv[2] || 'http://127.0.0.1:8787'
const env = process.env

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
let code = ''
for (let i = 0; i < 6; i++) code += alphabet[randomInt(alphabet.length)]

const post = (path, body) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

let opened
try {
  let response = await post('/meetings', {
    code,
    className: 'Electron-Web interoperability check',
    name: 'Bell Desktop Check',
    email: 'desktop-check@example.com',
    hostKey: env.BELL_HOST_KEY,
  })
  if (!response.ok) throw new Error(`create failed (${response.status}): ${await response.text()}`)
  opened = await response.json()

  response = await post('/join', {
    code,
    name: 'Bell Web Check',
    email: 'web-check@example.com',
  })
  if (!response.ok) throw new Error(`join failed (${response.status}): ${await response.text()}`)
  const joined = await response.json()

  if (joined.room !== opened.room || joined.code !== opened.code) {
    throw new Error('Electron and web clients resolved different rooms')
  }
  console.log('PASS: Electron host and website participant resolve the same live meeting')
} finally {
  if (opened) {
    await post('/end', { room: opened.room, hostSecret: opened.hostSecret }).catch(() => undefined)
  }
}
