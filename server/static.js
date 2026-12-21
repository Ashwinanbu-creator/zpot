import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../dist-web')
const mimeTypes = {
  '.wasm': 'application/wasm', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
}

// Serve only built public website files, never source, secrets, or server files.
export async function serveWebsite(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  let path
  try { path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname) }
  catch { return false }
  if (path === '/') path = '/index.html'
  const file = resolve(root, `.${path}`)
  if (!file.startsWith(root + sep)) return false
  let info
  try { info = await stat(file) } catch { return false }
  if (!info.isFile()) return false
  res.writeHead(200, {
    'content-type': mimeTypes[extname(file)] || 'application/octet-stream',
    'content-length': info.size,
    'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  })
  if (req.method === 'HEAD') res.end()
  else createReadStream(file).on('error', () => res.destroy()).pipe(res)
  return true
}
