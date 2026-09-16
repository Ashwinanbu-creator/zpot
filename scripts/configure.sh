#!/usr/bin/env bash
# Points the Bell Mac app at a meeting server.
#
#   ./scripts/configure.sh ws://10.0.0.5:7880 http://10.0.0.5:8787
#   ./scripts/configure.sh ws://10.0.0.5:7880 http://10.0.0.5:8787 "Booking reading class" zohocorp.com
#
# Writes ~/Library/Application Support/Bell/config.json, which the app reads at
# launch. Run it once per Mac; no rebuild needed.

set -euo pipefail

LIVEKIT_URL="${1:-}"
TOKEN_BASE="${2:-}"
CLASS_NAME="${3:-Booking reading class}"
EMAIL_DOMAIN="${4:-}"

if [[ -z "$LIVEKIT_URL" || -z "$TOKEN_BASE" ]]; then
  echo "usage: $0 <livekit-ws-url> <token-service-base-url> [default-class-name] [email-domain]" >&2
  echo "example: $0 ws://10.0.0.5:7880 http://10.0.0.5:8787 \"Booking reading class\" zohocorp.com" >&2
  exit 1
fi

# The app appends /meetings, /join and /roster itself.
TOKEN_BASE="${TOKEN_BASE%/}"
TOKEN_BASE="${TOKEN_BASE%/token}"

DIR="$HOME/Library/Application Support/Bell"
mkdir -p "$DIR"

cat > "$DIR/config.json" <<JSON
{
  "livekitUrl": "$LIVEKIT_URL",
  "tokenEndpoint": "$TOKEN_BASE",
  "defaultClassName": "$CLASS_NAME",
  "emailDomain": "$EMAIL_DOMAIN",
  "searchEngines": [
    { "id": "google", "label": "Google", "url": "https://www.google.com/search?q={q}" },
    { "id": "ulaa", "label": "Ulaa", "url": "https://ulaa.com/search?q={q}" }
  ],
  "workspaceBitrate": 3000000,
  "workspaceFps": 30
}
JSON

echo "Wrote $DIR/config.json"
if [[ -n "$EMAIL_DOMAIN" ]]; then
  echo "Note: the app will only accept @$EMAIL_DOMAIN addresses."
  echo "      Set BELL_EMAIL_DOMAIN=$EMAIL_DOMAIN on the server too — the client check is a"
  echo "      convenience, the server's is the one that counts."
fi
echo "Restart Bell to pick it up."
