/**
 * Stages the website for Catalyst Web Client Hosting.
 *
 * Catalyst serves `catalyst-client/` (see catalyst.json) at
 * https://<project domain>/app/. It needs index.html and client-package.json
 * at its top. The site is built in "catalyst" mode, which reads .env.catalyst
 * for the AppSail server address and the login page address.
 */
import { cp, rm, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const built = path.join(root, 'dist-web')
const staged = path.join(root, 'catalyst-client')

if (!existsSync(path.join(built, 'auth.html'))) {
  console.error('[zpot] dist-web/auth.html is missing. Run `npm run build:catalyst` first.')
  process.exit(1)
}
// A build that still points at this Mac would deploy cleanly and then fail for everyone.
for (const entry of await readdir(path.join(built, 'assets'))) {
  if (!entry.endsWith('.js')) continue
  const found = (await readFile(path.join(built, 'assets', entry), 'utf8')).match(/https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/)
  if (found) {
    console.error(`[zpot] ${entry} has ${found[0]} baked in. Build with \`npm run build:catalyst\`.`)
    process.exit(1)
  }
}

await rm(staged, { recursive: true, force: true })
await mkdir(staged, { recursive: true })
await cp(built, staged, { recursive: true })
await writeFile(path.join(staged, 'client-package.json'), JSON.stringify({
  name: 'zpot',
  version: '1.0.0',
  homepage: 'index.html',
  login_redirect: 'auth.html',
}, null, 2) + '\n')
console.log('[zpot] staged the website into catalyst-client/')
