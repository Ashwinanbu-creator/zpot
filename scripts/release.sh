#!/usr/bin/env bash
#
# Cut a new Bell release and (optionally) publish it, so every installed copy
# updates itself.
#
#   ./scripts/release.sh patch                       build 1.0.1
#   ./scripts/release.sh minor                       build 1.1.0
#   ./scripts/release.sh 2.0.0                       build an exact version
#   ./scripts/release.sh patch --upload user@host:/srv/bell/updates
#
# Three files have to reach the update server, and all three matter:
#
#   Bell-<version>-arm64.dmg      what a new person downloads
#   Bell-<version>-arm64-mac.zip  what existing copies update FROM
#   latest-mac.yml                the feed that tells them a new version exists
#
# Upload the .zip and .dmg BEFORE latest-mac.yml. The feed is what triggers the
# download; if it arrives first, apps will try to fetch a zip that is not there
# yet and log a failure.

set -euo pipefail
cd "$(dirname "$0")/.."

BUMP="${1:-}"
UPLOAD_TARGET=""

shift || true
while [ $# -gt 0 ]; do
  case "$1" in
    --upload) UPLOAD_TARGET="${2:-}"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

bold() { printf "\033[1m%s\033[0m\n" "$1"; }
warn() { printf "\033[33m%s\033[0m\n" "$1"; }
fail() { printf "\033[31m%s\033[0m\n" "$1" >&2; exit 1; }

if [ -z "$BUMP" ]; then
  echo "usage: ./scripts/release.sh <patch|minor|major|x.y.z> [--upload user@host:/path]" >&2
  exit 1
fi

# Each platform's installer has to be built on that platform. electron-builder
# can technically cross-build Windows from macOS through wine, but the result is
# unsigned and unreliable — use a Windows machine or CI for the Windows build.
case "$(uname -s)" in
  Darwin)  PLATFORM=mac ;;
  MINGW*|MSYS*|CYGWIN*) PLATFORM=win ;;
  *) fail "Run this on the machine whose installer you are building — macOS for the .dmg, Windows for the .exe." ;;
esac
bold "Building for: $PLATFORM"

# ---------------------------------------------------------------- warnings

FEED_URL="$(grep -A3 '^publish:' electron-builder.yml | grep 'url:' | sed 's/.*url: *//' | tr -d '\r')"
bold "Update feed: $FEED_URL"

case "$FEED_URL" in
  *bell.zoho.internal*)
    warn "That is still the example URL in electron-builder.yml."
    warn "An app that has already shipped cannot be told a new update URL"
    warn "except by another update — change it before your FIRST release."
    read -r -p "Continue anyway? [y/N] " reply
    [ "$reply" = "y" ] || [ "$reply" = "Y" ] || exit 1
    ;;
esac

if [ "$PLATFORM" = "mac" ] && [ -z "${CSC_LINK:-}${CSC_NAME:-}${APPLE_TEAM_ID:-}" ]; then
  warn ""
  warn "No signing identity in the environment — this build will be UNSIGNED."
  warn "macOS auto-update does NOT work on unsigned apps: Squirrel refuses the"
  warn "update and fails quietly, so people simply stay on the old version."
  warn "Fine for testing the build; not fine for a release people rely on."
  warn ""
fi

if [ "$PLATFORM" = "win" ] && [ -z "${CSC_LINK:-}${WIN_CSC_LINK:-}" ]; then
  warn ""
  warn "No code signing certificate — this build will be UNSIGNED."
  warn "Unlike macOS, Windows auto-update still works unsigned; what people get"
  warn "is a SmartScreen warning on first install. An Authenticode certificate"
  warn "removes that. Less urgent than the macOS case, but worth budgeting for."
  warn ""
fi

# ---------------------------------------------------------------- build

bold "Bumping version ($BUMP)…"
npm version "$BUMP" --no-git-tag-version >/dev/null
VERSION="$(node -p "require('./package.json').version")"
bold "Building Bell $VERSION…"

npm run build
if [ "$PLATFORM" = "mac" ]; then
  npx electron-builder --mac --arm64 --publish never
else
  npx electron-builder --win --publish never
fi

# ---------------------------------------------------------------- verify

if [ "$PLATFORM" = "mac" ]; then
  # The zip is what Squirrel.Mac updates from; the dmg is only for first installs.
  ARTIFACTS=("release/Bell-${VERSION}-arm64-mac.zip" "release/Bell-${VERSION}-arm64.dmg")
  FEED="release/latest-mac.yml"
else
  # On Windows the installer itself is both the download and the update payload.
  ARTIFACTS=("release/Bell Setup ${VERSION}.exe")
  FEED="release/latest.yml"
fi

for f in "${ARTIFACTS[@]}" "$FEED"; do
  [ -f "$f" ] || fail "Expected $f but it was not produced. Check the build output above."
done

echo
bold "Bell $VERSION built for $PLATFORM."
ls -lh "${ARTIFACTS[@]}" "$FEED" | awk '{printf "  %-46s %s\n", $9, $5}'

# ---------------------------------------------------------------- publish

if [ -n "$UPLOAD_TARGET" ]; then
  echo
  bold "Uploading to $UPLOAD_TARGET"
  # Payload first, feed last — see the note at the top of this file.
  scp "${ARTIFACTS[@]}" "$UPLOAD_TARGET/"
  scp "$FEED" "$UPLOAD_TARGET/"
  bold "Published. Installed copies will pick it up within four hours,"
  bold "or immediately the next time someone opens Bell."
else
  echo
  bold "To publish, copy these to your update server — installers FIRST, feed LAST:"
  for f in "${ARTIFACTS[@]}"; do echo "  $f"; done
  echo "  $FEED"
  echo
  echo "Or re-run with:  ./scripts/release.sh $BUMP --upload user@host:/srv/bell/updates"
fi
