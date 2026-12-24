/**
 * Generates Veylora's application icon without any external tooling.
 *
 * Writes `build/icon.png` (256 px) and `build/icon.ico` (16–256 px, PNG entries)
 * and the Tauri bundle icons under `src-tauri/icons/` from a tiny rasterizer:
 * a rounded indigo tile with a "V" glyph, drawn with 4× supersampling so the
 * edges stay clean at every size.
 *
 * Run with `npm run icon`.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const root = path.resolve(import.meta.dirname, '..')
const buildDir = path.join(root, 'build')
const SIZES = [256, 128, 64, 48, 32, 16]
const SUPERSAMPLE = 4

/* -------------------------------------------------------------------------- */
/* Rasterizer                                                                 */
/* -------------------------------------------------------------------------- */

const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value)

function roundedRectDistance(x, y, size, radius) {
  const half = size / 2
  const qx = Math.abs(x - half) - (half - radius)
  const qy = Math.abs(y - half) - (half - radius)
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
  const inside = Math.min(Math.max(qx, qy), 0)
  return outside + inside - radius
}

function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared === 0 ? 0 : clamp01(((px - ax) * dx + (py - ay) * dy) / lengthSquared)
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function mix(a, b, t) {
  return a + (b - a) * t
}

/** Draws one icon size and returns straight RGBA bytes. */
function render(size) {
  const width = size * SUPERSAMPLE
  const radius = width * 0.22

  // Glyph box and stroke width, in supersampled pixels.
  const left = width * 0.28
  const right = width * 0.72
  const top = width * 0.27
  const bottom = width * 0.74
  const halfStroke = width * 0.062

  const buffer = new Float64Array(width * width * 4)

  for (let y = 0; y < width; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const cx = x + 0.5
      const cy = y + 0.5
      const offset = (y * width + x) * 4

      // Tile: indigo-to-violet gradient, one pixel of feathering on the edge.
      const tile = clamp01(0.5 - roundedRectDistance(cx, cy, width, radius))
      if (tile <= 0) continue
      const gradient = (cx + cy) / (2 * width)
      let r = mix(24, 62, gradient)
      let g = mix(18, 40, gradient)
      let b = mix(52, 148, gradient)
      let a = tile

      // Glyph: two diagonals meeting at the bottom point, rounded caps.
      const center = width * 0.5
      const glyph = Math.min(
        segmentDistance(cx, cy, left, top, center, bottom),
        segmentDistance(cx, cy, right, top, center, bottom),
      )
      const ink = clamp01(0.5 + (halfStroke - glyph))
      if (ink > 0) {
        const shade = cy / width
        r = mix(r, mix(255, 214, shade), ink)
        g = mix(g, mix(240, 196, shade), ink)
        b = mix(b, 255, ink)
      }

      buffer[offset] = r
      buffer[offset + 1] = g
      buffer[offset + 2] = b
      buffer[offset + 3] = a * 255
    }
  }

  // Box-filter down to the requested size.
  const out = Buffer.alloc(size * size * 4)
  const area = SUPERSAMPLE * SUPERSAMPLE
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const offset = ((y * SUPERSAMPLE + sy) * width + (x * SUPERSAMPLE + sx)) * 4
          r += buffer[offset]
          g += buffer[offset + 1]
          b += buffer[offset + 2]
          a += buffer[offset + 3]
        }
      }
      const offset = (y * size + x) * 4
      out[offset] = Math.round(r / area)
      out[offset + 1] = Math.round(g / area)
      out[offset + 2] = Math.round(b / area)
      out[offset + 3] = Math.round(a / area)
    }
  }
  return out
}

/* -------------------------------------------------------------------------- */
/* PNG + ICO encoding                                                         */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buffer) {
  let crc = -1
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

function encodePng(rgba, size) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0 // no per-scanline filter
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function encodeIco(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2) // icon
  header.writeUInt16LE(images.length, 4)
  const entries = []
  let offset = 6 + images.length * 16
  for (const image of images) {
    const entry = Buffer.alloc(16)
    entry[0] = image.size >= 256 ? 0 : image.size
    entry[1] = image.size >= 256 ? 0 : image.size
    entry.writeUInt16LE(1, 4) // planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32BE(0, 8)
    entry.writeUInt32LE(image.data.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    offset += image.data.length
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.data)])
}

/* -------------------------------------------------------------------------- */

fs.mkdirSync(buildDir, { recursive: true })
const images = SIZES.map((size) => ({ size, data: encodePng(render(size), size) }))

const png = images.find((image) => image.size === 256)
const ico = encodeIco(images)
fs.writeFileSync(path.join(buildDir, 'icon.png'), png.data)
fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico)

// Tauri reads its bundle icons from src-tauri/icons.
const tauriIconsDir = path.join(root, 'src-tauri', 'icons')
fs.mkdirSync(tauriIconsDir, { recursive: true })
const imageFor = (size) => images.find((image) => image.size === size).data
fs.writeFileSync(path.join(tauriIconsDir, '32x32.png'), imageFor(32))
fs.writeFileSync(path.join(tauriIconsDir, '128x128.png'), imageFor(128))
fs.writeFileSync(path.join(tauriIconsDir, '128x128@2x.png'), png.data)
fs.writeFileSync(path.join(tauriIconsDir, 'icon.png'), png.data)
fs.writeFileSync(path.join(tauriIconsDir, 'icon.ico'), ico)

console.log(
  `icon: ${path.join(buildDir, 'icon.png')} (${png.data.length} bytes), ${path.join(buildDir, 'icon.ico')} (${SIZES.join(', ')} px), tauri icons in ${tauriIconsDir}`,
)
