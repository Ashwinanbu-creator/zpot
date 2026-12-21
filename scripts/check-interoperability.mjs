import { randomInt } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const base = process.argv[2] || 'https://bell-50046116829.development.catalystappsail.in'
const envText = await readFile(new URL('../server/.env.deploy', import.meta.url), 'utf8')
const env = Object.fromEntries(
  envText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const at = line.indexOf('=')
      return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/^['"]|['"]$/g, '')]
    }),
)

if (!env.BELL_HOST_KEY) throw new Error('server/.env.deploy has no BELL_HOST_KEY')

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
