import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // Same alias as the web build, so tests can import the browser code in src/web.
    alias: { '@shared': resolve(__dirname, 'src/shared') },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
