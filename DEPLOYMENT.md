# Put BELL online

## Current status

The website and hosting configuration are prepared. No public deployment exists
yet. Render and LiveKit account setup is the next step. The existing `.dmg` still
uses localhost and must not be distributed as an online-ready installer.

## What people will use

- Open the BELL HTTPS link on their phone or computer.
- Enter name and email, then join using the meeting code (prefilled by a meeting link).
- Hosts choose **Host a class** and enter the organiser's host password.
- In a browser meeting, **Copy link** copies a URL containing the meeting code.
- Hosts can use camera, microphone, chat, and the private participant register.
- Supported desktop browsers offer **Share screen** with a browser picker.
  Share the content tab/window; sharing the entire BELL host window also exposes
  everything visible in it, including the host-only register.
- Mobile browsers without screen capture can host camera/voice classes.
- The native Mac app retains its embedded browsing, PDF and green-screen workspace.

This is a browser version, not Windows/Android/iOS native installers. Real-device
camera, audio, screen-sharing, reconnect and end-class tests are required before
sending the link to a class.

## Account setup

1. Create/sign in to [Render](https://dashboard.render.com/register).
   GitHub sign-in is available.
2. Create/sign in to [LiveKit Cloud](https://cloud.livekit.io).
3. Accept account terms yourself. Choose free options for the initial trial;
   review any billing prompt before activating a paid service.
4. In LiveKit, create a project and obtain its project URL (`wss://...`), API key
   and API secret. Enter secrets into Render's environment settings; never put
   them in the frontend, GitHub source, or a chat message.

## Deploy

1. Connect this source to a private GitHub repository. This folder was not a Git
   repository when inspected. The `.gitignore` excludes dependencies, builds,
   logs and local environment files. Review staged files before pushing.
2. In Render, create a Blueprint from that repository using `render.yaml`.
   Review the repository access requested by the Render integration.
3. Fill in `LIVEKIT_PUBLIC_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`.
   The Blueprint generates a random `BELL_HOST_KEY`; retrieve it privately from
   Render for authorised hosts. Do not include it in participant links.
4. The build installs both packages, runs `npm run build:web`, then starts
   `node server/index.js`. Render assigns the port and HTTPS address.
5. Open the Render address and test with a host and a participant on different
   networks. Check camera, audio, chat, screen sharing, stopping sharing, camera
   fallback, reconnect, and ending a class for everyone.
6. Share the HTTPS address or a meeting link only after those checks pass.

The API and website share the same origin, so the app needs no build-time server
URL. `VITE_BELL_TOKEN_ENDPOINT` is optional for separate frontend hosting.
Never set a host password or LiveKit API secret in a `VITE_` variable: these are
public browser build values.

## Trial limits

The prepared service uses Render's free plan. Free services sleep after idle
periods and can restart; BELL's meeting codes and participant registers are held
in memory and disappear on a restart. Existing media connections may continue
while code lookup and ending the class become unavailable. This is a trial
configuration, not reliable daily classroom hosting. Before regular use, select
an always-on service and add persistent meeting state. Keep one API instance
until state is shared across instances.

LiveKit also has usage and concurrency quotas. Check the selected plan against
your class size. No paid plan or subscription has been activated by this work.

Names/emails are self-entered, not verified sign-ins. Host access uses a shared
password. Use organisation SSO before treating the app as a verified internal
classroom. Cloud deployment places meeting services outside your own computer;
review your organisation's hosting requirements before using it for work.

References: [Render free limits](https://render.com/docs/free),
[LiveKit quotas](https://docs.livekit.io/deploy/admin/quotas-and-limits/),
[browser screen capture](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia).

## Local verification

```bash
npm run typecheck
npm run build:web
node scripts/test-deployment.mjs
npm run build
```

The deployment test verifies website assets, private-file isolation, host
password checks, code lookup, participant token privacy and roster access. It
uses an isolated temporary API process and does not make a LiveKit connection.

## Mac installer after the server is online

Use `scripts/set-server.sh` with the LiveKit `wss://` URL and Render `https://`
URL, configure the host password privately on authorised host Macs, then rebuild
the installer. Never bake a shared host password into a public installer.
Code-signing/notarisation and download hosting are separate remaining steps if
native Mac distribution is still needed.
