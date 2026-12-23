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
