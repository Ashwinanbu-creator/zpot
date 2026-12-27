# Put Zpot online (Catalyst)

Zpot runs on Zoho Catalyst, project **Zpot** (ID 72877000000199053, org 60088527616, Development):

| Piece | Where |
|---|---|
| Website + login page (`auth.html`) | Web Client Hosting: https://zpot-60088527616.development.catalystserverless.in/app/ |
| Meeting / account server (`server/`) | AppSail `zpot`: https://zpot-50049520573.development.catalystappsail.in |
| Meetings and attendee lists | Data Store tables `ZpotMeetings`, `ZpotRoster` |
| Accounts | Catalyst Authentication (embedded login) |
| Video | LiveKit Cloud (Catalyst cannot host a media server) |

## Deploy

1. Once: `cp .env.catalyst.example .env.catalyst` and `cp server/.env.deploy.example server/.env.deploy`,
   then fill in `server/.env.deploy` (LiveKit pair, `BELL_HOST_KEY`, `ZPOT_SESSION_SECRET`,
   optional `ZPOT_ADMIN_EMAIL`). Never commit either file.
2. `npm run deploy:catalyst` builds the website, stages it in `catalyst-client/`, stages only the
   server code in `catalyst-appsail/`, merges the secrets into AppSail's config for the length of
   the deploy, and deploys both. `CATALYST_ONLY=appsail:zpot` or `CATALYST_ONLY=client` deploys one.

## How sign-in works

Sign-up asks for name and email; Catalyst emails a link to set the password. Sign-in happens on
`auth.html`, which turns the Catalyst session into a Zpot session at `/account/*` on the server.
The desktop app opens that page in its own window, the phone app in the browser (back via
`zpot://auth`); both redeem a one-time code bound to a PKCE verifier. Apps send plain-text JSON
so their requests need no CORS preflight (the Catalyst gateway refuses the desktop's file:// origin).
Use a different email for Zpot than the Catalyst console login: Catalyst does not treat project
admins as app users.

## Mac releases and in-app updates

1. Bump `version` in `package.json` (installed apps only update to a higher version).
2. `GH=/path/to/gh npm run release:mac` builds the app, signs it with "Bell Local Signing", makes
   `Zpot-mac-arm64.dmg`, `Zpot-mac-arm64.zip` and `latest-mac.yml`, and uploads them as GitHub
   release `v<version>`. The website's Download button follows `releases/latest`.
3. Installed copies check `latest-mac.yml` a few seconds after launch and every 4 hours
   (`electron/mac-update.ts`), download the zip in the background, check its sha512 and that it is
   signed with the same certificate, then swap it in when Zpot quits (or at once from
   "Restart now"). A banner and a macOS notification say when it is ready.

Always sign releases with the same certificate: an update signed differently is refused, and macOS
would drop the camera and screen-recording permissions.

---

# Previous hosting (Render), kept for reference

# Zpot web and desktop

Node 24 or later runs the API and serves dist-web at the same origin. Use one API instance.
LiveKit carries media directly. Keep LIVEKIT_API_KEY and LIVEKIT_API_SECRET server-side only.

## Local

Run npm ci and npm ci --prefix server. Start livekit-server --dev on loopback.
Run npm run web and open http://localhost:8787. For desktop development set
BELL_TOKEN_ENDPOINT=http://localhost:8787 and BELL_LIVEKIT_URL=ws://localhost:7880
when running npm run dev. Use separate browser profiles for host and guest.

## Production

For a free static dashboard, publish dist-web from npm run build:web with
VITE_ZPOT_API_ORIGIN set to the public HTTPS web service origin. Leave it unset
on the combined service. Keep LiveKit credentials exclusively on the API.
The static site sends one background health request when opened. Calls can
still take longer to start when the API has been idle. Meeting links use
the root page with a code query parameter.

The Render blueprint uses a free Singapore instance. Configure LIVEKIT_PUBLIC_URL (wss),
LIVEKIT_API_KEY and LIVEKIT_API_SECRET from the same project. Keep the same signing
credentials to preserve reusable room ownership. Hosting is open by default.
Names and emails are self-entered. Monitor LiveKit usage and control access before
sharing broadly. Free hosting can sleep. The temporary database can disappear at
restart or deployment. For durable storage mount a persistent volume and set
BELL_DB_PATH to a file on it. SQLite uses WAL. Use SQLite online backups.
Active meeting records and rosters expire after 12 hours by default.
Notes, saved room keys, tasks and recordings stay on the user's device.
A new website origin has separate browser storage.

Check /health and test audio, screen sharing and reconnect on separate networks.
Use scripts/set-server.sh with the public LiveKit wss and website https origins
before building a distributable desktop app. Mac release requires signing and
notarization for public distribution.

## Checks

Run npm run typecheck, npm run build:web, npm run build, node scripts/test-store.mjs
and node scripts/test-deployment.mjs. The latter uses an isolated database.
node scripts/check-interoperability.mjs creates and ends a test session locally.

## Google Calendar

One-click Google Calendar needs Zpot's own OAuth client IDs. See GOOGLE_CALENDAR.md for the
one-time Google Cloud setup (VITE_GOOGLE_CLIENT_ID for the web build, package.json
"googleCalendar" for the desktop app).
