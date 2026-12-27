# Zpot

Meetings, classes and watch parties next to your calendar, tasks and notes, for Mac and web.

[Website](https://ashwinanbu-creator.github.io/zpot/) · [Open the web app](https://zpot-60088527616.development.catalystserverless.in/app/)

## What it does

- **Meetings:** video calls with screen sharing, chat, reactions, raised hands, background blur and green screen.
- **Classes:** a teaching workspace on Mac for web pages, PDFs, photos and videos, with controls to mute, remove or promote students.
- **Watch parties:** everyone watches in sync, with your own SRT or VTT subtitles.
- **Captions:** live captions in Tamil and English. On Mac, speech recognition runs on your computer.
- **Workspace:** calendar, tasks and notes, with optional Google Calendar sync.

Guests join with a code and their name. They do not need an account.

## Built with

Electron, React, TypeScript, Vite, LiveKit, Firebase and Node.js.

## Run it locally

You need Node.js 24 or later and the LiveKit server (on Mac: `brew install livekit`).

```bash
npm ci
npm ci --prefix server
livekit-server --dev
```

Then, in a second terminal:

```bash
npm run web
```

Open http://localhost:8787.

See [DEPLOYMENT.md](DEPLOYMENT.md) for desktop development, hosting and checks, and [GOOGLE_CALENDAR.md](GOOGLE_CALENDAR.md) for calendar setup.

## Project layout

| Folder | Contents |
| --- | --- |
| `src/` | The React app |
| `electron/` | The Mac desktop app |
| `server/` | The meeting API |
| `mobile/` | The Android app |
| `landing/` | The website |

## Author

Anbarasan V
