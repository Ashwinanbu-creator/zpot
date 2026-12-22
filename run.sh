#!/usr/bin/env bash
#
# Bell — one command to run everything on this Mac.
#
#   ./run.sh
#
# Starts the LiveKit SFU and the token service in the background, then runs the
# app in the foreground. Ctrl-C stops all three. Logs land in .run/.
#
# This is for local development and testing. For a real deployment the server
# belongs on a VM — see the README.

set -euo pipefail
cd "$(dirname "$0")"

RUN_DIR=".run"
mkdir -p "$RUN_DIR"

bold() { printf "\033[1m%s\033[0m\n" "$1"; }
warn() { printf "\033[33m%s\033[0m\n" "$1"; }
fail() { printf "\033[31m%s\033[0m\n" "$1" >&2; exit 1; }

PIDS=()
cleanup() {
  echo
  bold "Stopping Bell…"
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# ---------------------------------------------------------------- checks

[ "$(uname -s)" = "Darwin" ] || fail "Bell is a macOS app; run this on your Mac."

command -v node >/dev/null || fail "Node is not installed. Install it with:  brew install node"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || fail "Node 20 or newer is required (you have $(node -v))."

if ! command -v livekit-server >/dev/null; then
  if command -v brew >/dev/null; then
    bold "Installing the LiveKit server (one time)…"
    brew install livekit
  else
    fail "livekit-server is missing and Homebrew is not installed.
Install Homebrew from https://brew.sh, then:  brew install livekit"
  fi
fi

# ---------------------------------------------------------------- deps

if [ ! -d node_modules ]; then
  bold "Installing app dependencies (a few minutes, once)…"
  npm install
fi

if [ ! -d server/node_modules ]; then
  bold "Installing server dependencies…"
  (cd server && npm install --omit=dev --no-audit --no-fund)
fi

# ---------------------------------------------------------------- ports

port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

for port in 7880 8787 5173; do
  if port_busy "$port"; then
    fail "Port $port is already in use. Another copy of Bell is probably running.
Find it with:  lsof -nP -iTCP:$port -sTCP:LISTEN"
  fi
done

wait_for_port() {
  local port="$1" name="$2" tries=60
  while [ "$tries" -gt 0 ]; do
    port_busy "$port" && return 0
    sleep 0.5
    tries=$((tries - 1))
  done
  fail "$name did not come up on port $port. Check $RUN_DIR/${name}.log"
}

# ---------------------------------------------------------------- start

# livekit-server --dev always uses the key pair devkey/secret. Never use these
# for anything real; a deployed server reads its own from server/.env.
export LIVEKIT_API_KEY=devkey
export LIVEKIT_API_SECRET=secret
export LIVEKIT_PUBLIC_URL="ws://localhost:7880"
export BELL_LIVEKIT_URL="$LIVEKIT_PUBLIC_URL"
export BELL_TOKEN_ENDPOINT="http://localhost:8787"
export BELL_HOST_KEY="${BELL_HOST_KEY:-letmein}"
export PORT=8787

bold "Starting the meeting server…"
livekit-server --dev > "$RUN_DIR/livekit.log" 2>&1 &
PIDS+=($!)
wait_for_port 7880 livekit

bold "Starting the token service…"
(cd server && node index.js) > "$RUN_DIR/token.log" 2>&1 &
PIDS+=($!)
wait_for_port 8787 token

echo
bold "Bell is starting."
echo "  Host key:     $BELL_HOST_KEY"
echo "  Logs:         $RUN_DIR/livekit.log, $RUN_DIR/token.log"
echo "  Second copy:  BELL_MULTI=1 npx electron .   (in another terminal, to test as a participant)"
echo
warn "Hosting needs Screen Recording permission: System Settings › Privacy & Security ›"
warn "Screen Recording. macOS only applies it after you quit and reopen the app."
echo

npm run dev
