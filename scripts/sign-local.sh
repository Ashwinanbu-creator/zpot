#!/bin/bash
# Signs a local Bell build with the fixed "Bell Local Signing" certificate in the
# login keychain. One fixed certificate means macOS sees every rebuild as the
# same app, so Camera / Microphone / Screen Recording grants survive updates.
# (Ad-hoc builds get a new identity each time and lose those grants.)
set -euo pipefail
APP="${1:-release/mac-arm64/Zpot.app}"
ID="Bell Local Signing"
# The certificate lives in its own keychain so signing never needs the login
# password. It locks again after a restart; its password sits beside config.json.
KC="$HOME/Library/Keychains/bell-signing.keychain-db"
security unlock-keychain -p "$(cat "$HOME/Library/Application Support/Bell/signing-keychain.pass")" "$KC"
codesign --force --deep --options runtime \
  --entitlements build/entitlements.mac.plist \
  --keychain "$KC" --sign "$ID" "$APP"
codesign --verify --deep --strict "$APP"
echo "signed $APP with $ID"
