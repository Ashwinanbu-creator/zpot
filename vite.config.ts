import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  // Electron loads the built renderer from file://, so assets must be relative.
  base: './',
  build: {
    outDir: mode === 'web' ? 'dist-web' : 'dist',
    emptyOutDir: true,
    target: mode === 'web' ? 'es2022' : 'chrome128',
    sourcemap: false,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
}))
