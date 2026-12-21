/**
 * Keep only the build that was just made.
 *
 * electron-builder never removes what it wrote last time, so release/ quietly
 * accumulated seven versions of the same app — and the person being handed a
 * link then has to work out which of seven .dmg files is the current one. The
 * wrong guess is invisible: an old build installs perfectly and simply lacks
 * whatever was fixed, which is exactly how three releases went unnoticed here.
 *
 * Runs after a successful build, so a failed one cannot delete the artefacts
 * you still have.
 */

import { readdir, rm } from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const releaseDir = path.join(root, 'release')
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

let entries
try {
  entries = await readdir(releaseDir)
} catch {
  process.exit(0)
}

const keep = `Bell-${version}-`
const stale = entries.filter((name) => name.startsWith('Bell-') && !name.startsWith(keep))

for (const name of stale) {
  await rm(path.join(releaseDir, name), { recursive: true, force: true })
}

console.log(
  stale.length
    ? `[bell] release/ pruned to ${version} (${stale.length} file(s) from older builds removed)`
    : `[bell] release/ holds ${version} only`,
)
