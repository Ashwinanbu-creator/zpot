import { createReadStream, existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Where the built website is.
 *
 * Two candidates, because one file serves two layouts. In the repo the build
 * lands in `bell/dist-web`, one level up from `server/`. In the Catalyst
 * AppSail bundle the client is copied in beside this file, because only what
 * sits under the app directory is uploaded — a `../` path would point outside
 * the bundle at something that was never shipped.
 *
 * Resolved once at startup, not per request: the directory does not move while
 * the process runs, and a missing one should fail the same way every time
 * rather than depending on which URL was asked for first.
 */
const here = dirname(fileURLToPath(import.meta.url))
const root =
  [resolve(here, 'dist-web'), resolve(here, '../dist-web')].find(existsSync) ??
  resolve(here, '../dist-web')
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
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
