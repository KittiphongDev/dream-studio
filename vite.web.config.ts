import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

/**
 * The browser build: the same renderer, with `src/web` standing in for the Electron main
 * process. `npm run build:web` writes a static site to `dist-web/`.
 */
export default defineConfig({
  root: resolve(__dirname, 'src/web'),
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer/src'),
    },
  },
  build: {
    outDir: resolve(__dirname, 'dist-web'),
    emptyOutDir: true,
    // main.tsx awaits the renderer import at the top level.
    target: 'es2022',
  },
})
