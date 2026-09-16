#!/usr/bin/env bash
#
# Bakes the server address into the build, so the .dmg you hand out already
# knows where to connect and nobody has to configure their own Mac.
#
#   ./scripts/set-server.sh wss://bell.zoho.internal http://bell.zoho.internal:8787
#   ./scripts/set-server.sh wss://... http://... "Booking reading class" zohocorp.com
#
# Run this BEFORE npm run dist:mac. It edits the "bell" block in package.json.

set -euo pipefail
cd "$(dirname "$0")/.."

LIVEKIT_URL="${1:-}"
TOKEN_BASE="${2:-}"
CLASS_NAME="${3:-Booking reading class}"
EMAIL_DOMAIN="${4:-}"

if [[ -z "$LIVEKIT_URL" || -z "$TOKEN_BASE" ]]; then
  cat >&2 <<'USAGE'
usage: ./scripts/set-server.sh <livekit-ws-url> <token-service-base-url> [class-name] [email-domain]

  livekit-ws-url          ws:// for a LAN test, wss:// in production
  token-service-base-url  no trailing /token — the app appends its own paths

example:
  ./scripts/set-server.sh wss://bell.zoho.internal http://bell.zoho.internal:8787 \
    "Booking reading class" zohocorp.com
USAGE
  exit 1
fi

case "$LIVEKIT_URL" in
  ws://*|wss://*) ;;
  *) echo "The LiveKit URL must start with ws:// or wss:// (got: $LIVEKIT_URL)" >&2; exit 1 ;;
esac

case "$TOKEN_BASE" in
  http://*|https://*) ;;
  *) echo "The token service URL must start with http:// or https:// (got: $TOKEN_BASE)" >&2; exit 1 ;;
esac

case "$LIVEKIT_URL" in
  *localhost*|*127.0.0.1*)
    echo "WARNING: $LIVEKIT_URL only works on the machine running the server." >&2
    echo "         A .dmg built with this will not connect on anyone else's Mac." >&2
    ;;
esac

TOKEN_BASE="${TOKEN_BASE%/}"
TOKEN_BASE="${TOKEN_BASE%/token}"

node - "$LIVEKIT_URL" "$TOKEN_BASE" "$CLASS_NAME" "$EMAIL_DOMAIN" <<'NODE'
const fs = require('node:fs')
const [livekitUrl, tokenEndpoint, defaultClassName, emailDomain] = process.argv.slice(2)

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
pkg.bell = {
  ...(pkg.bell ?? {}),
  livekitUrl,
  tokenEndpoint,
  defaultClassName,
  emailDomain,
}
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n')
console.log('Baked into package.json:')
for (const [k, v] of Object.entries(pkg.bell)) {
  if (k.startsWith('_')) continue
  console.log(`  ${k.padEnd(18)} ${v || '(not set)'}`)
}
NODE

echo
echo "Now build the installer:  npm run dist:mac"
