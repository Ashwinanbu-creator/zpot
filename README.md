# Bell

A macOS meeting app where the host's **workspace** — a live browser and PDF
reader — is the meeting, and the host stands in front of it, keyed off a green
screen.

Built for internal Zoho use. Electron + React + LiveKit.

---

## Signing in

Name and work email are captured once, on first launch, and both are required —
a class register full of "Guest 1" is no register at all. They live in
`~/Library/Application Support/Bell/profile.json` and are reused for every
meeting; "Not you?" in the lobby edits them.

Set `BELL_EMAIL_DOMAIN=zohocorp.com` on the server to refuse anything else.

**Emails are host-only, and enforced server-side.** They are deliberately kept
out of LiveKit participant metadata, because metadata is broadcast to every
client in the room — hiding it in the UI would be decoration, not privacy.
Instead the roster lives on the token service and only a caller holding the host
key can read it. Participants see each other's names; the host sees names and
addresses.

---

## Classes and codes

The host names the class — default **Booking reading class** — and Bell returns a
six-character code like `4F7-K2M`. That code is the whole join flow: a
participant types it and nothing else. The alphabet excludes I, O, 0 and 1,
because these get read aloud and written on whiteboards.

The code sits in the title bar throughout the meeting and copies to the clipboard
on click. Codes expire after 12 hours (`BELL_MEETING_TTL_HOURS`).

Typing a code in the lobby looks it up as you go and shows the class name under
the field, so a mistyped character is caught before someone joins the wrong
class.

---

## The two screens

**Host**

```
┌──────────────────────────────────────────────────┬──────────┐
│ [ Nagercoil rainfall ×│ syllabus.pdf ×│ + ]      │          │
│ PDF │  ← → ↻  [ search / URL ]                     │          │
│                                                  │          │
│   live browser or PDF        ┌──────────┐        │   chat   │
│                              │ speaking │        │   25%    │
│                              └──────────┘        │          │
│                                       ┌────────┐ │          │
│            75%                        │  you   │ │          │
│                                       │ keyed  │ │          │
├──────────────────────────────────────────────────┤          │
│  45  [tile][tile][tile][tile][tile][tile] …      │          │
└──────────────────────────────────────────────────┴──────────┘
   mic · camera · green screen · hide people · people   END CLASS
```

The tab bar and address field are the host's controls and are **not shared**.
Only the page area beneath them is captured, so the class sees the search
results or the PDF, never the machinery for driving them.

**Hide people** drops the filmstrip and the speaker tile and gives the workspace
the whole stage. Worth knowing: the compositor reads the captured rectangle
every frame, so the outgoing track grows and sharpens at the same moment —
participants get a better picture, not just the host.

**End class** is the host's only exit. Leaving quietly would strand everyone in
a room with no workspace, so the button ends it for everyone: the server deletes
the LiveKit room, every participant is disconnected with "The host ended the
class", and the join code stops working so nobody walks back in with a code they
wrote down. It asks for confirmation first.

**Participant**

```
┌──────────────────────────────────────────────────┬──────────┐
│                                                  │          │
│   the host's workspace, exactly as they see it   │          │
│                              ┌──────────┐        │   chat   │
│            75%               │ speaking │        │   25%    │
│                              └──────────┘        │          │
│ ┌────────┐  ╭──────────────╮                     │          │
│ │  you   │  │ You + 44 others │  ← opens People  │          │
│ └────────┘  ╰──────────────╯                     │          │
└──────────────────────────────────────────────────┴──────────┘
```

Double-click the workspace to go full-bleed.

### Why the register is a tab and not a pop-up

Chat and People are tabs in the right-hand column. On the host's screen that is
a correctness requirement, not a layout preference.

Bell publishes the workspace by capturing that rectangle of the window — actual
pixels. Anything drawn over it is encoded and sent, whatever the DOM says about
nesting, portals or z-index. A floating register would have broadcast all 45
email addresses to the class the moment the host opened it. Being *outside the
captured rectangle* is the only thing that makes it private.

Everything host-only follows the same rule: the End confirmation is anchored to
that column, and the toast and the sound-blocked button sit over the title bar
and the control bar. Any new host-only overlay must stay out of the captured
rectangle too — putting it "on top" is exactly what does not work here.

---

## How it actually works

**One track, not two.** The host's camera is never published on its own. It is
keyed against the green screen in a WebGL shader, drawn over the workspace, and
then the whole workspace rectangle is captured and sent as a single video track.
Two consequences: WebRTC codecs have no alpha channel, so a "transparent" camera
track would arrive with a black box around the host — compositing before
encoding sidesteps that entirely; and everyone's downlink carries one picture
instead of two.

**The workspace is captured, not mirrored.** Electron's display-media handler is
pinned to Bell's own window (no system picker), and the compositor crops to the
workspace's live `DOMRect` every frame. Replaying URLs on each client would be
crisper, but it desyncs the moment the host scrolls, clicks, or opens a PDF —
and a shared workspace that is subtly different for each viewer is worse than a
slightly soft one that is identical.

**The host's camera is not mirrored.** Self-views are normally flipped so you
see yourself as in a mirror, but this canvas is inside the captured rectangle —
a flip would be baked into the single published track, and anything the host
held up would read backwards for all 45 viewers.

**The active speaker excludes the host.** The host's voice would win nearly
every audio sample, and pinning the host's face in the corner of the host's own
workspace is not information anyone needs.

**The role is decided server-side.** A client claiming `role: "host"` proves it
with the host key; the token service is the only place that decision is made, and
the LiveKit grant only lets a host publish a screen-share source.

**Text over motion.** The workspace track is published with
`contentHint = 'detail'`, `degradationPreference: 'maintain-resolution'` and no
simulcast — small type staying readable matters more than smooth scrolling.

---

## Run it on your own Mac first

One command, no Docker:

```bash
cd ~/Documents/BELL/bell
./run.sh
```

It checks Node, installs `livekit-server` via Homebrew if it is missing, installs
dependencies on first run, starts the SFU and the token service in the
background, and opens the app. Ctrl-C stops all three. Logs go to `.run/`.

The app's defaults already point at `localhost`, so nothing needs configuring.
Bell asks for your name and email once, then opens the lobby: switch to **Host a
class**, keep the default class name, enter the host key (`letmein`), and start.
Bell shows you the code to read out.

<details>
<summary>Running the three pieces by hand</summary>

```bash
brew install livekit
livekit-server --dev          # terminal 1

./scripts/dev-server.sh       # terminal 2

npm install && npm run dev    # terminal 3
```

</details>

### Testing both sides on one Mac

Normally Bell refuses to open twice. To be the host in one window and a
participant in another:

```bash
npm run build          # once
BELL_MULTI=1 npx electron .
```

Run that as many times as you like; each copy gets its own profile. Turn the
camera off in the second window — two Bell windows fighting over one webcam is
a fight neither wins.

---

## Build the .dmg

```bash
cd ~/Documents/BELL/bell
npm run dist:mac       # → release/Bell-1.0.0-arm64.dmg
```

This is an **unsigned** build. It runs on your own Mac — right-click the app →
Open, once — but colleagues will hit Gatekeeper. To sign and notarise you need
an Apple Developer account ($99/yr):

```bash
export APPLE_ID=you@zohocorp.com
export APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
export APPLE_TEAM_ID=XXXXXXXXXX
npx electron-builder --mac --arm64 --publish never
```

…after removing `afterSign: null` from `electron-builder.yml`.

The app icon comes from `build/icon.png` (your logo); electron-builder turns it
into the `.icns` during the build.

---

## Giving it to everyone else

Three things stand between a working app on your Mac and forty-five people
using it. In order, because each one blocks the next.

### 1. The server has to live somewhere they can reach

This is the blocker. Right now everything points at `localhost`, which means
the app only works on the machine running the server. A `.dmg` built today
would install fine on a colleague's Mac and then fail to connect to anything.

Put the server on a VM they can all reach (see **Deploy for real** below), then
come back here.

### 2. Bake the address into the build

```bash
./scripts/set-server.sh wss://bell.zoho.internal http://bell.zoho.internal:8787 \
  "Booking reading class" zohocorp.com
npm run dist:mac
```

The address travels inside the app, so nobody runs a setup script on their own
Mac. Without this, every one of the forty-five needs `configure.sh` first, and
the ones who forget just see "Could not reach the Bell server".

### 3. Get past Gatekeeper

An unsigned app is awkward on your own Mac and genuinely hostile on someone
else's — on macOS 15 the old right-click → Open shortcut is gone, and each
person has to visit System Settings › Privacy & Security and click **Open
Anyway** after being told the app is damaged or from an unidentified developer.
For forty-five people that is forty-five support conversations.

**Sign and notarise instead.** It needs an Apple Developer account ($99/yr):

```bash
export APPLE_ID=you@zohocorp.com
export APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
export APPLE_TEAM_ID=XXXXXXXXXX
npx electron-builder --mac --arm64 --publish never
```

…after removing `afterSign: null` from `electron-builder.yml`. The `.dmg` then
opens with a double-click, like any other app.

### 4. Hand out the file

The `.dmg` is about 100 MB. Any internal share works — Zoho WorkDrive, an
internal download page, or MDM.

**If Zoho pushes software with MDM, use it.** Besides installing the app, an
MDM can pre-grant Screen Recording with a PPPC profile, which means hosts never
see that permission prompt at all. This only works for a **signed** app, which
is another reason step 3 is worth doing.

### What each person actually has to do

| | Participants (44) | Host |
|---|---|---|
| Install | yes | yes |
| Name + email, once | yes | yes |
| Camera + mic permission | yes | yes |
| **Screen Recording permission** | **no** | yes |

Screen Recording is only for whoever shares a workspace. Participants need
nothing beyond a normal install — worth saying up front, or forty-four people
will go hunting for a setting they do not need.

---

## Shipping updates

Once Bell is on ninety Macs, you need to be able to change it without asking
ninety people to download anything. That is what this does.

### The hard requirement

**macOS auto-update only works on a signed app.** Squirrel — the updater
underneath — refuses to apply an update whose signature it cannot verify, and it
fails *silently*: no error for the user, they simply stay on the old version
forever while your release sits on the server. So signing is no longer optional
once you want updates. Apple Developer account, $99/yr.

### Setting it up, once

1. Change the `publish.url` in `electron-builder.yml` to your own server. Do
   this **before the first release** — an app that has already shipped cannot be
   told a new update URL except by another update, and if the URL was wrong
   there is no update to send.
2. Serve the files. `docker compose up -d` now includes a small nginx that
   serves `server/updates/` on port 8080; put it behind your TLS terminator at
   the same URL you just set.

### Every release after that

```bash
./scripts/release.sh patch --upload user@host:/srv/bell/updates
```

That bumps the version, builds, and uploads. Installed copies notice within four
hours, or immediately the next time someone opens Bell.

Three files go out, and all three matter:

| File | Role |
|---|---|
| `Bell-<v>-arm64.dmg` | What a new person downloads |
| `Bell-<v>-arm64-mac.zip` | What **existing copies update from** — Squirrel cannot use a .dmg |
| `latest-mac.yml` | The feed that tells apps a new version exists |

Upload the zip and dmg **before** the feed. The feed is the trigger; if it lands
first, every app tries to fetch a zip that is not there yet. The script already
does them in that order.

### What people actually experience

Nothing, mostly. The update downloads in the background and installs the next
time they quit Bell. If they want it sooner there is a **Restart now** button —
but it only ever appears in the lobby.

That last part is deliberate. An update that restarts the app during a class
would drop ninety people mid-sentence, so Bell will not do it. Being one version
behind for an afternoon is strictly better than that.

---

## Deploy for real

Forty-five people cannot mesh peer-to-peer — that dies around six — so the SFU
has to live somewhere everyone can reach. Self-hosted, so no meeting media
leaves Zoho infrastructure.

**On a Linux VM:**

```bash
git clone <your repo> bell && cd bell
cp .env.example server/.env
```

Edit `server/.env`:

```
LIVEKIT_API_KEY=bellkey
LIVEKIT_API_SECRET=<openssl rand -hex 32>
LIVEKIT_PUBLIC_URL=ws://10.0.0.5:7880     # what the Macs will dial
BELL_HOST_KEY=<a real password>
```

Then:

```bash
cd server && docker compose up -d && docker compose logs -f
```

Open **TCP 7880, 7881, 8787** and **UDP 50000–50059** on the firewall and the
cloud security group. Without the UDP range everything falls back to TCP and the
workspace goes soft.

**On each Mac:**

```bash
./scripts/configure.sh ws://10.0.0.5:7880 http://10.0.0.5:8787 \\
  "Booking reading class" zohocorp.com
```

That writes `~/Library/Application Support/Bell/config.json`. No rebuild, no
reinstall — just restart Bell.

### Before it goes past a LAN test

- **TLS.** Use `wss://` and put the token service behind HTTPS. Unencrypted
  signalling carrying access tokens across a corporate network is not defensible.
- **TURN.** Symmetric NAT on corporate and home networks is common, and without
  TURN those people simply never connect. `server/livekit.yaml` has the block
  stubbed out — give it a real hostname and certificate.
- **The host key is a shared password.** Anyone who has it can start a class as
  host, and it is also what authorises reading participants' email addresses.
  Swap the check in `server/index.js` for Zoho SSO before this goes wide.
- **Join codes and the roster live in memory.** Restarting the token service
  drops both. Fine for a day's classes; move them to Redis before you run two
  token services behind a load balancer.
- **Capacity.** One SFU node handles a few hundred participants. Past that, add
  Redis back and run a second node.

---

## macOS permissions

Bell asks for the camera and microphone on first launch. **Screen Recording is
different** — macOS gives no API to prompt for it, so the host must turn Bell on
in System Settings › Privacy & Security › Screen Recording and then quit and
reopen the app. Bell detects the missing permission and shows a button that
opens the right settings pane.

Without it, the host joins and can talk, but nobody sees the workspace.

---

## Layout of the code

```
electron/
  main.ts          window, permissions, capture pinning, PDF dialog, config,
                   profile on disk, forced dark theme
  preload.ts       the only bridge into the renderer (contextIsolation is on)
src/
  screens/         ProfileScreen (first run), Lobby, HostScreen, JoineeScreen
  components/      Workspace (the browser), chat, filmstrip, people sheet, controls
  hooks/
    useBellRoom    LiveKit: join, tracks, chat, speakers, host-only roster
    useLocalCamera raw getUserMedia for the host, kept outside LiveKit on purpose
  lib/
    chromaKey.ts   WebGL2 YCbCr keyer with spill suppression
    compositor.ts  window capture → crop to the workspace → one published track
    api.ts         create a class, join by code, read the roster
server/
  index.js         classes, join codes, tokens, host-only roster
  livekit.yaml     SFU config
  docker-compose.yml
```

---

## What is not built yet

Honest list, so nothing is a surprise:

- **Recording.** LiveKit's Egress service handles this; it is a separate
  container and a storage bucket.
- **Waiting room / admission control.** Anyone with the six-character code can
  walk in — there is no approval step and the host cannot eject anyone. Bind the
  token service to Zoho SSO before this goes wide.
- **Host mute / remove participant.** The grants are in place to add it; the UI
  is not.
- **Reconnect polish.** LiveKit reconnects on its own and the UI says so, but the
  workspace capture does not automatically restart if macOS tears it down during
  a sleep/wake cycle — there is a "Resume sharing" button instead.
- **Windows and Linux builds.** The capture path uses macOS-specific permission
  checks. The rest is portable.
