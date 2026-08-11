import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

const shared = resolve(__dirname, 'src/shared')

/**
 * Lock the renderer down in packaged builds.
 *
 * Only applied on build: Vite's dev server relies on inline scripts and eval for
 * hot module replacement, so a strict policy would break `npm run dev`. The renderer
 * never talks to the network directly — the main process owns every outbound call —
 * so `connect-src 'self'` is accurate rather than merely cautious.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'dreamstudio:csp',
    apply: 'build',
    transformIndexHtml(html) {
      return {
        html,
        tags: [
          {
            tag: 'meta',
            attrs: {
              'http-equiv': 'Content-Security-Policy',
              content: [
                "default-src 'self'",
                "script-src 'self'",
                // React style props compile to style attributes, which this covers.
                "style-src 'self' 'unsafe-inline'",
                "img-src 'self' data:",
                "font-src 'self' data:",
                "connect-src 'self'",
              ].join('; '),
            },
            injectTo: 'head-prepend',
          },
        ],
      }
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': shared } },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': shared } },
  },
  renderer: {
    plugins: [react(), contentSecurityPolicy()],
    resolve: {
      alias: {
        '@shared': shared,
        '@renderer': resolve(__dirname, 'src/renderer/src'),
      },
    },
  },
})
