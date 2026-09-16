/**
 * Ad-hoc sign the packaged .app.
 *
 * Without a Developer ID certificate electron-builder skips signing entirely,
 * which leaves the bundle carrying Electron's own linker signature: identifier
 * "Electron", no sealed resources, and `codesign --verify` failing outright.
 * macOS then has no stable identity to attach a Screen Recording grant to, so
 * the permission the host switches on in System Settings never applies to the
 * app that actually runs.
 *
 * Signing ad-hoc ("-") seals the bundle and gives it the identifier from
 * Info.plist. The cdhash still changes with every build — only a real
 * Developer ID makes a grant survive an update — but the grant now matches the
 * app instead of silently failing.
 */
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

/** Every .dylib under a framework version, which must be signed before it. */
function walkDylibs(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return walkDylibs(full)
    return e.name.endsWith('.dylib') ? [full] : []
  })
}

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return

  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const entitlements = path.join(__dirname, '..', 'build', 'entitlements.mac.plist')
  const frameworks = path.join(app, 'Contents', 'Frameworks')

  const sign = (target, withEntitlements) =>
    execFileSync(
      'codesign',
      [
        '--force',
        '--sign',
        '-',
        '--options',
        'runtime',
        ...(withEntitlements ? ['--entitlements', entitlements] : []),
        target,
      ],
      { stdio: 'inherit' },
    )

  // Inner-out, never --deep: --deep re-signs nested code in the wrong order and
  // leaves the framework unloadable. Helpers and the outer app carry the
  // entitlements; plain dylibs and frameworks take a bare signature.
  const entries = fs.existsSync(frameworks) ? fs.readdirSync(frameworks) : []
  for (const name of entries) {
    const target = path.join(frameworks, name)
    if (name.endsWith('.framework')) {
      for (const lib of walkDylibs(path.join(target, 'Versions', 'A'))) sign(lib, false)
      sign(path.join(target, 'Versions', 'A'), false)
    } else if (name.endsWith('.app')) {
      sign(target, true)
    } else if (name.endsWith('.dylib')) {
      sign(target, false)
    }
  }
  sign(app, true)
  // Fail the build rather than ship a bundle macOS will refuse to identify.
  execFileSync('codesign', ['--verify', '--strict', app], { stdio: 'inherit' })
  console.log(`  • ad-hoc signed  ${app}`)
}
