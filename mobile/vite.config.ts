import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

import pkg from '../package.json'

/**
 * Zpot for Android — the phone build.
 *
 * Its own Vite config on purpose: the desktop (vite.config.ts at the repo
 * root) and the website are never touched by anything here. The phone UI lives
 * in mobile/src and only *imports* the shared account, meeting and storage
 * code from ../src, so a change made for the phone cannot reach the Mac app.
 */
const here = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  root: here,
  envDir: here,
  plugins: [react()],
  define: {
    __BELL_VERSION__: JSON.stringify(pkg.version),
  },
  base: './',
  publicDir: fileURLToPath(new URL('../public', import.meta.url)),
  build: {
    outDir: 'www',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
  server: {
    port: 5175,
    strictPort: true,
    fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] },
  },
})
