/**
 * Publish a Mac release that installed copies of Zpot update themselves to.
 *
 *   npm run release:mac            build, sign, package and upload
 *   node scripts/release-mac.mjs --no-upload   package only (release/upload-<version>/)
 *
 * Bump "version" in package.json first: installed apps update only to a
 * version higher than their own.
 *
 * The app is signed with our own "Bell Local Signing" certificate (see
 * scripts/sign-local.sh), so electron-builder cannot package it: it would sign
 * again, ad hoc. Instead this script takes the signed app and makes
 *   Zpot-mac-arm64.dmg  what the website's Download button gives people,
 *   Zpot-mac-arm64.zip  what the in-app updater downloads and installs,
 *   latest-mac.yml      tells installed apps which version is newest
 *                       (electron/mac-update.ts reads it),
 * then uploads them as GitHub release v<version>. The website links to
 * releases/latest, so it serves the new DMG as soon as the release is out.
 * Every update must be signed with the same certificate as the app it
 * replaces, or macOS refuses to install it.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const REPO = 'Ashwinanbu-creator/zpot'
const APP = path.join(root, 'release/mac-arm64/Zpot.app')
const upload = !process.argv.includes('--no-upload')

const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const out = path.join(root, `release/upload-${version}`)
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', ...opts })
const fail = (msg) => { console.error(`release-mac: ${msg}`); process.exit(1) }

// ---- the app must be this version and signed with our certificate
if (!existsSync(APP)) fail(`${APP} is missing. Run npm run app:local first.`)
const plist = path.join(APP, 'Contents/Info.plist')
const built = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', plist]).trim()
if (built !== version) fail(`the app is version ${built} but package.json says ${version}. Rebuild with npm run app:local.`)
// codesign prints the signature details on stderr.
const sigInfo = execFileSync('codesign', ['-dvv', APP], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] })
const authority = (sigInfo || run('sh', ['-c', 'codesign -dvv "$0" 2>&1', APP])).match(/^Authority=(.*)$/m)?.[1]
if (authority !== 'Bell Local Signing') fail(`the app is signed by "${authority ?? 'nobody'}", not "Bell Local Signing". Run bash scripts/sign-local.sh.`)
run('codesign', ['--verify', '--deep', '--strict', APP])

// ---- package
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const dmg = path.join(out, 'Zpot-mac-arm64.dmg')
const zip = path.join(out, 'Zpot-mac-arm64.zip')

console.log('making the .zip the updater installs…')
// ditto keeps the symlinks and extended attributes the signature depends on.
run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', APP, zip])

console.log('making the .dmg people download…')
const stage = path.join(out, 'dmg-stage')
mkdirSync(stage)
run('ditto', [APP, path.join(stage, 'Zpot.app')])
symlinkSync('/Applications', path.join(stage, 'Applications'))
run('hdiutil', ['create', '-volname', 'Zpot', '-srcfolder', stage, '-ov', '-format', 'ULFO', dmg])
rmSync(stage, { recursive: true, force: true })

const sha512 = (file) => new Promise((resolve, reject) => {
  const hash = createHash('sha512')
  createReadStream(file).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('base64'))).on('error', reject)
})
const zipSha = await sha512(zip)
const dmgSha = await sha512(dmg)
const feed = [
  `version: ${version}`,
  'files:',
  `  - url: Zpot-mac-arm64.zip`,
  `    sha512: ${zipSha}`,
  `    size: ${statSync(zip).size}`,
  `  - url: Zpot-mac-arm64.dmg`,
  `    sha512: ${dmgSha}`,
  `    size: ${statSync(dmg).size}`,
  'path: Zpot-mac-arm64.zip',
  `sha512: ${zipSha}`,
  `releaseDate: '${new Date().toISOString()}'`,
  '',
].join('\n')
const yml = path.join(out, 'latest-mac.yml')
writeFileSync(yml, feed)
const gb = (f) => (statSync(f).size / 1e9).toFixed(2) + ' GB'
console.log(`packaged ${version}: dmg ${gb(dmg)}, zip ${gb(zip)} in ${out}`)
if (!upload) process.exit(0)

// ---- upload. gh makes a draft, uploads every file, then publishes, so no one
// sees a half-uploaded release and installed apps never find a feed without its zip.
const gh = process.env.GH || 'gh'
const tag = `v${version}`
const exists = (() => { try { run(gh, ['release', 'view', tag, '--repo', REPO]); return true } catch { return false } })()
if (exists) fail(`release ${tag} already exists. Bump the version, or delete that release first.`)
console.log(`uploading ${tag} (this takes a while: about ${gb(dmg)} + ${gb(zip)})…`)
run(gh, [
  'release', 'create', tag, zip, dmg, yml,
  '--repo', REPO,
  '--title', `Zpot ${version} for Mac`,
  '--notes', `Zpot ${version} for Macs with Apple silicon.\n\nNew here? Download Zpot-mac-arm64.dmg, open it and drag Zpot into Applications.\nAlready have Zpot? It updates itself: the new version downloads in the background and installs the next time you quit.`,
], { stdio: 'inherit' })
console.log(`published ${tag}: https://github.com/${REPO}/releases/tag/${tag}`)
