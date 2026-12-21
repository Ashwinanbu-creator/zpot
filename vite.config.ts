import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

import pkg from './package.json'

export default defineConfig(({ mode }) => {
  /**
   * The two browser builds.
   *
   * `web` points the page at a token service somewhere else (.env.web);
   * `catalyst` is the hosted one, where the AppSail serves the page and the API
   * from a single origin (.env.catalyst). Nothing about the *output* differs —
   * and it must not, because a catalyst build that fell through to the Electron
   * branch would compile for chrome128, which is not what a class full of
   * Safari and Firefox is running, and would write over dist/, the renderer the
   * desktop app loads.
   */
  const isWeb = mode === 'web' || mode === 'catalyst'
  return {
    plugins: [react()],
    /**
     * The real version, baked in at build time.
     *
     * The desktop app asks Electron what it is running. A website has nobody
     * to ask, and the web build answered with a hard-coded '1.0.0' — so every
     * deploy, however new, told the host it was version 1.0.0 and there was no
     * way to tell from inside the app which build was live.
     */
    define: {
      __BELL_VERSION__: JSON.stringify(pkg.version),
    },
    // Electron loads the built renderer from file://, so assets must be relative.
    base: './',
    build: {
      outDir: isWeb ? 'dist-web' : 'dist',
      emptyOutDir: true,
      target: isWeb ? 'es2022' : 'chrome128',
      sourcemap: false,
    },
    server: {
      port: 5173,
      strictPort: true,
    },
  }
})
