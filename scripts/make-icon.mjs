/**
 * Generates the application icon.
 *
 * Written by hand rather than committed as a binary so the mark stays tied to the
 * design tokens: change the accent in tokens.css, re-run this, and the icon follows.
 * PNG is assembled directly (signature, IHDR, IDAT, IEND) because the only thing
 * needed is a flat raster, and that is a few lines of zlib rather than a dependency.
 *
 *   node scripts/make-icon.mjs
 */

import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SIZE = 1024
const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, '..', 'build', 'icon.png')

// Straight from src/renderer/src/ui/tokens.css.
const BG = [0x1c, 0x1e, 0x22]
const ACCENT = [0x4c, 0x8d, 0xff]
const DIM = [0x3a, 0x4a, 0x66]

const pixels = Buffer.alloc(SIZE * SIZE * 3)

function set(x, y, [r, g, b]) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return
  const offset = (y * SIZE + x) * 3
  pixels[offset] = r
  pixels[offset + 1] = g
  pixels[offset + 2] = b
}

// Ground.
for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) set(x, y, BG)
}

/**
 * The mark: a set of vertical bars of varying height, centred — the shape of an
 * arrangement, and the one image this app is actually about.
 */
const BARS = [0.34, 0.62, 0.9, 0.52, 0.74, 0.42, 0.86, 0.58]
// Sized to fill roughly 80% of the canvas: an icon that floats in the middle of its
// tile reads as smaller than its neighbours in a dock or task bar.
const barWidth = Math.round(SIZE * 0.076)
const gap = Math.round(SIZE * 0.028)
const totalWidth = BARS.length * barWidth + (BARS.length - 1) * gap
const startX = Math.round((SIZE - totalWidth) / 2)
const centreY = SIZE / 2
const radius = Math.round(barWidth / 2)

BARS.forEach((height, index) => {
  const x0 = startX + index * (barWidth + gap)
  const half = Math.round((SIZE * 0.72 * height) / 2)
  // Alternate emphasis so the mark reads as rhythm rather than a plain bar chart.
  const colour = index % 2 === 0 ? ACCENT : DIM

  for (let y = centreY - half; y <= centreY + half; y += 1) {
    for (let x = x0; x < x0 + barWidth; x += 1) {
      // Round the caps: square ends look like a spreadsheet at small sizes.
      const dyTop = centreY - half + radius - y
      const dyBottom = y - (centreY + half - radius)
      const dx = x - (x0 + radius) + 0.5

      if (dyTop > 0 && dx * dx + dyTop * dyTop > radius * radius) continue
      if (dyBottom > 0 && dx * dx + dyBottom * dyBottom > radius * radius) continue

      set(x, y, colour)
    }
  }
})

// --- PNG assembly ----------------------------------------------------------

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)

  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body) >>> 0)

  return Buffer.concat([length, body, crc])
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buffer) {
  let c = 0xffffffff
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// Each scanline is prefixed with its filter type; 0 means none.
const raw = Buffer.alloc(SIZE * (SIZE * 3 + 1))
for (let y = 0; y < SIZE; y += 1) {
  const rowStart = y * (SIZE * 3 + 1)
  raw[rowStart] = 0
  pixels.copy(raw, rowStart + 1, y * SIZE * 3, (y + 1) * SIZE * 3)
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 2 // truecolour
ihdr[10] = 0 // deflate
ihdr[11] = 0 // adaptive filtering
ihdr[12] = 0 // no interlace

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
])

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, png)
console.log(`Wrote ${out} (${SIZE}x${SIZE}, ${(png.length / 1024).toFixed(1)} KB)`)
