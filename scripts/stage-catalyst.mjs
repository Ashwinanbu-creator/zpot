/**
 * Stages the built website into the AppSail bundle.
 *
 * Catalyst uploads one directory and only what is inside it, so `server/` — the
 * token service — is the app root, and the client has to be copied in beside
 * it. `server/static.js` looks for a sibling `dist-web` first for exactly this
 * reason; in the repo it finds `../dist-web` instead and local testing is
 * unaffected.
 *
 * Copied rather than symlinked: the CLI zips the directory, and a symlink into
 * a parent folder is either dropped or followed to nothing on the far side.
 */

import { cp, rm, mkdir, readdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const built = path.join(root, 'dist-web')
const staged = path.join(root, 'server', 'dist-web')

if (!existsSync(built)) {
  console.error('[bell] dist-web is not there. Run `npm run build:catalyst`, which builds it first.')
  process.exit(1)
}

/**
 * The one mistake this script exists to catch.
 *
 * `npm run build:web` reads .env.web, which pins the token endpoint at
 * http://localhost:8787 so both halves can be tested on one machine. A bundle
 * built that way deploys cleanly, loads cleanly, and then every visitor's page
 * tries to reach a server on their own laptop. Nothing errors; people just
 * cannot join. So the built bundle is read back and checked, because the
 * failure is invisible everywhere later.
 */
const assets = path.join(built, 'assets')
for (const entry of await readdir(assets)) {
  if (!entry.endsWith('.js')) continue
  const source = await readFile(path.join(assets, entry), 'utf8')
  const found = source.match(/https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/)
  if (found) {
    console.error(`[bell] ${entry} has ${found[0]} baked into it.`)
    console.error('[bell] That is a .env.web build. Use `npm run build:catalyst`, which reads .env.catalyst')
    console.error('[bell] and leaves the endpoint empty so the page talks to the origin it came from.')
    process.exit(1)
  }
}

await rm(staged, { recursive: true, force: true })
await mkdir(path.dirname(staged), { recursive: true })
await cp(built, staged, { recursive: true })

console.log(`[bell] staged the website into server/dist-web`)
