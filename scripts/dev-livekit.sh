#!/usr/bin/env bash
# Runs the local LiveKit dev server, and restarts it whenever this Mac's IP
# address changes.
#
# Why this exists: livekit-server reads the machine's IP once, at startup. It
# binds its media port to that address and hands the same address to every
# client as the place to send audio and video. A laptop that moves between
# office Wi-Fi, home Wi-Fi and a VPN gets a new IP, and the server carries on
# advertising the old one.
#
# The symptom is specific and misleading: the class opens, the host gets a code,
# people can join and chat — and then every client fails with
# "could not establish pc connection", because the media has nowhere to go. It
# looks like a broken app. It is a stale IP.
#
# Leave this running in a terminal instead of `livekit-server --dev`.

set -uo pipefail
cd "$(dirname "$0")/.."

BIN=./.run/bin/livekit-server
[ -x "$BIN" ] || BIN=$(command -v livekit-server) || {
  echo "livekit-server not found. brew install livekit" >&2
  exit 1
}

# The IP on whichever interface currently carries the default route — the same
# one livekit-server picks for itself.
current_ip() {
  local dev
  dev=$(route get default 2>/dev/null | awk '/interface:/{print $2}')
  [ -n "$dev" ] && ipconfig getifaddr "$dev" 2>/dev/null
}

trap 'kill 0' EXIT INT TERM

while true; do
  ip=$(current_ip)
  echo "[bell] starting livekit-server on ${ip:-<no network>}"
  "$BIN" --dev &
  pid=$!

  while kill -0 "$pid" 2>/dev/null; do
    sleep 5
    now=$(current_ip)
    if [ "$now" != "$ip" ]; then
      echo "[bell] IP changed: ${ip:-none} -> ${now:-none}. Restarting so clients"
      echo "[bell] are given an address that still exists."
      kill "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
      break
    fi
  done

  # Either the IP moved or livekit itself exited. Either way, go round again —
  # a class in progress is better served by a server that comes back.
  sleep 1
done
