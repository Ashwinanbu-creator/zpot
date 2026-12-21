/**
 * Serves the web build on this machine.
 *
 * Deliberately dependency-free — Node's own http and fs, nothing installed.
 * This exists so testing the participant page never needs an extra package or
 * a second toolchain, and it is thrown away the moment the app is hosted
 * somewhere real (Catalyst, or any static host: `dist-web/` is just files).
 *
 * ## Why localhost specifically
 *
 * Browsers refuse the microphone and camera on an insecure origin, and Bell
 * refuses a non-HTTPS token endpoint for the same reason. `localhost` is the
 * one exception every browser makes — it counts as a secure context without a
 * certificate. So this works on this machine and *will not* work from a phone
 * on the same Wi-Fi by IP address, which needs HTTPS and therefore a real
 * host. That is not a bug here; it is the thing hosting solves.
 */

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', 'dist-web')
const port = Number(process.env.PORT || 5174)

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
}

if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('No web build found. Run `npm run build:web` first.')
  process.exit(1)
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  // Resolve inside the build directory and nowhere else: without the prefix
  // check, a request for ../../.ssh would be served happily.
  let file = path.join(root, decodeURIComponent(url.pathname))
  if (!file.startsWith(root)) {
    res.writeHead(403).end('Forbidden')
    return
  }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
  // Single-page app: any unknown path is the app's own route, not a 404.
  if (!fs.existsSync(file)) file = path.join(root, 'index.html')

  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
  const body = fs.readFileSync(file)
  res.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    // Nothing here is worth a stale cache while it is being iterated on.
    'cache-control': 'no-store',
  })
  res.end(body)
})

server.listen(port, '127.0.0.1', () => {
  console.log('')
  console.log('  Bell — participant page')
  console.log(`  Open:  http://localhost:${port}`)
  console.log('')
  console.log('  The meeting server must also be running (token service on 8787,')
  console.log('  LiveKit on 7880). Stop this with Control-C.')
  console.log('')
})
