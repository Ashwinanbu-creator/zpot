#!/usr/bin/env bash
# Starts the Bell token service against a local `livekit-server --dev`.
#
# Terminal 1:  brew install livekit && livekit-server --dev
# Terminal 2:  ./scripts/dev-server.sh
# Terminal 3:  npm run dev
#
# livekit-server --dev always uses the key pair devkey/secret, which is why
# those are hard-coded here. Never use this script for anything real.

set -euo pipefail
cd "$(dirname "$0")/../server"

if [ ! -d node_modules ]; then
  echo "Installing the token service's dependencies…"
  npm install --omit=dev --no-audit --no-fund
fi

export LIVEKIT_API_KEY=devkey
export LIVEKIT_API_SECRET=secret
export LIVEKIT_PUBLIC_URL="${LIVEKIT_PUBLIC_URL:-ws://localhost:7880}"
export BELL_HOST_KEY="${BELL_HOST_KEY:-letmein}"
export PORT=8787

echo "Token service starting. Host key is: $BELL_HOST_KEY"
exec node index.js
