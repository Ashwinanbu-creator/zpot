# Google Calendar: one-time setup for the Zpot owner

Users press **Connect Google Calendar**, pick their account in Google's window,
click **Allow**, and their calendar syncs. For that to work, Zpot ships its own
OAuth client IDs. You create them once in Google Cloud. Users never paste
anything. The Google Calendar API is free.

> **Zpot's live setup (done 23 Dec 2026):** project **zpot-c6cfb** (the Firebase project) under
> veeramanisuganya80@gmail.com. The Calendar API is enabled. The consent screen is **In production**, External.
> The web client is `265163033316-jqq2…` (made 23 Dec; the older `av5d…` was deleted) and the desktop client is `265163033316-ec4g…`.
> Keep it **In production**. Switching to Testing would also block Zpot's Firebase Google login for anyone not on the test list.

## 1. Project and API

1. Open https://console.cloud.google.com and create a project named **Zpot**.
2. Go to **APIs & Services → Library**, search for **Google Calendar API**, and click **Enable**.

## 2. Consent screen (Google Auth Platform)

1. Go to **APIs & Services → OAuth consent screen** (also called **Google Auth Platform → Branding**).
2. App name: **Zpot**. Add a support email and a developer contact email.
3. Audience: **External**. Publishing status: **Testing**.
4. **Data access → Add or remove scopes**: add
   - `openid`
   - `.../auth/userinfo.email`
   - `https://www.googleapis.com/auth/calendar.events`
5. **Audience → Test users**: add the Google address of everyone who should be able to connect.
   In Testing mode only these accounts can sign in.

## 3. Desktop client (Mac and Windows app)

1. **Credentials → Create credentials → OAuth client ID → Application type: Desktop app**. Name it *Zpot desktop*.
2. Put the client ID and the client secret in `google-client.json` at the project root
   (next to `package.json`). The file is gitignored, so the secret stays out of the public repo,
   and electron-builder packs it into the app:

   ```json
   {
     "desktopClientId": "1234-abc.apps.googleusercontent.com",
     "desktopClientSecret": "GOCSPX-..."
   }
   ```

   Google treats a desktop app's client secret as not confidential, but its token
   endpoint still requires it. For a quick local test you can instead set
   `ZPOT_GOOGLE_DESKTOP_CLIENT_ID` and `ZPOT_GOOGLE_DESKTOP_CLIENT_SECRET` in the
   environment before `npm run dev`.
3. Rebuild the app (`npm run dist:mac` or `npm run app:local`). The app signs in through
   the user's browser using a loopback redirect on 127.0.0.1 with PKCE. You don't need to register a redirect URI.

## 4. Web client (the website)

1. **Credentials → Create credentials → OAuth client ID → Application type: Web application**. Name it *Zpot web*.
2. Under **Authorized JavaScript origins** add every origin that serves Zpot:
   - `http://localhost:5174` (Vite dev, `npx vite --mode web --port 5174`)
   - `http://localhost:8787` (`npm run web`)
   - `https://zpot-app.onrender.com` (production; exact scheme and host, no path or trailing slash)

   No redirect URIs are needed. The site uses the Google Identity Services popup.
3. Put the client ID (it is not a secret) in `.env.web`:

   ```
   VITE_GOOGLE_CLIENT_ID=1234-xyz.apps.googleusercontent.com
   ```

   For the live site, Render builds the page itself and never sees `.env.web`.
   In the Render dashboard open the **zpot** service, go to **Environment**, add `VITE_GOOGLE_CLIENT_ID`
   with the same value, and redeploy. It is declared in `render.yaml`. For local builds, run `npm run build:web` again.

## Limits and verification

- In **Testing** mode, at most **100 test users** can connect, and only accounts on the test-user list.
  Google expires their sign-in after **7 days**, so desktop users then see *Reconnect*.
- **In production but unverified** (Zpot today): any Google account can connect after clicking
  *Advanced → Go to Zpot (unsafe)* on Google's warning screen. Sign-ins don't expire after 7 days, but only
  **100 users in total, ever**, can grant the calendar permission until the app is verified.
- `calendar.events` is a *sensitive* scope (not restricted). To open Zpot to any Google account
  and remove the 7-day expiry, click **Publish app** and submit it for **verification**. Verification is free.
  You need a privacy policy URL and a homepage on a domain you verify in Search Console. You also need a
  short screen recording of the Connect flow and a written reason for the scope. It usually takes a few days to a few weeks.
  Until it is approved, unverified apps show the "Google hasn't verified this app" warning and the 100-user cap applies.
- The website cannot refresh tokens without a click. A Google token lasts one hour. After it expires,
  or in a new tab, web users click **Reconnect** once. The desktop app refreshes silently.

## Advanced override

Settings → Calendar → *Advanced: use your own Google OAuth client* still accepts a custom client ID,
plus a secret on desktop. It is meant for testing only. Leave it empty to use the built-in clients.
