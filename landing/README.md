# Zpot landing page

A static page (`index.html` + `assets/`). It has no build step and is separate from the desktop app and the web app.

## Hosting

GitHub Pages serves the `gh-pages` branch, which holds just this folder. After changing the page, commit on `main` and run:

    bash landing/publish-pages.sh

## Preview locally

    node landing/serve.mjs        # http://localhost:5190

## The two buttons

Both are set in one place, near the top of the script in `index.html`:

    const LINKS = {
      dmg: 'https://github.com/Ashwinanbu-creator/zpot/releases/latest/download/Zpot-mac-arm64.dmg',
      web: 'https://zpot-60088527616.development.catalystserverless.in/app/',
    }

- **Download for Mac** links to the `Zpot-mac-arm64.dmg` file on the latest GitHub Release. The DMG is about 1 GB, too big
  for the repo (100 MB limit), so `downloads/*.dmg` is gitignored. To ship a new build, attach the new DMG to a new release
  under exactly that file name; the link always follows the latest release.
- **Open in web** opens the Zpot web app. The "Have a code?" box opens the same address with `?code=…`.

## Mac Gatekeeper

A DMG that isn't signed with an Apple Developer ID and notarised makes macOS show "cannot be opened" or "is damaged" on other people's Macs.
For public downloads, turn on notarisation in `electron-builder.yml` before building.

## Images

`assets/*-light.jpg` and `assets/*-dark.jpg` are screenshots of the real web app with sample data (sample name: Priya Raman).
