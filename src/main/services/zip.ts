import zlib from 'node:zlib'

export interface ZipEntry {
  name: string
  data: Buffer
}

const SIG_EOCD = 0x06054b50
const SIG_EOCD64 = 0x06064b50
const SIG_EOCD64_LOCATOR = 0x07064b50
const SIG_CENTRAL = 0x02014b50
const SIG_LOCAL = 0x04034b50

/**
 * A dependency-free ZIP reader. It understands the central directory, stored
 * and deflated entries and the ZIP64 extension used by large VSIX packages.
 */
export function extractZip(buffer: Buffer): ZipEntry[] {
  const eocd = findEocd(buffer)
  if (eocd < 0) throw new Error('Not a valid ZIP/VSIX archive (end of central directory not found).')

  let entryCount = buffer.readUInt16LE(eocd + 10)
  let centralOffset = buffer.readUInt32LE(eocd + 16)

  if (entryCount === 0xffff || centralOffset === 0xffffffff) {
    const locator = findSignatureBackwards(buffer, SIG_EOCD64_LOCATOR, eocd)
    if (locator >= 0) {
      const eocd64Offset = Number(buffer.readBigUInt64LE(locator + 8))
      if (eocd64Offset + 56 <= buffer.length && buffer.readUInt32LE(eocd64Offset) === SIG_EOCD64) {
        entryCount = Number(buffer.readBigUInt64LE(eocd64Offset + 32))
        centralOffset = Number(buffer.readBigUInt64LE(eocd64Offset + 48))
      }
    }
  }

  const entries: ZipEntry[] = []
  let cursor = centralOffset
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== SIG_CENTRAL) break

    const flags = buffer.readUInt16LE(cursor + 8)
    const method = buffer.readUInt16LE(cursor + 10)
    let compressedSize = buffer.readUInt32LE(cursor + 20)
    let uncompressedSize = buffer.readUInt32LE(cursor + 24)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    let localOffset = buffer.readUInt32LE(cursor + 42)
    const nameStart = cursor + 46
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString(flags & 0x0800 ? 'utf8' : 'latin1')
    const extraStart = nameStart + nameLength
    const extra = buffer.subarray(extraStart, extraStart + extraLength)

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      const zip64 = readZip64Extra(extra)
      if (zip64.uncompressedSize !== undefined) uncompressedSize = zip64.uncompressedSize
      if (zip64.compressedSize !== undefined) compressedSize = zip64.compressedSize
      if (zip64.localOffset !== undefined) localOffset = zip64.localOffset
    }

    const local = localOffset
    if (local + 30 <= buffer.length && buffer.readUInt32LE(local) === SIG_LOCAL) {
      const localNameLength = buffer.readUInt16LE(local + 26)
      const localExtraLength = buffer.readUInt16LE(local + 28)
      const dataStart = local + 30 + localNameLength + localExtraLength
      const safeName = normalizeEntryName(name)
      if (safeName && compressedSize >= 0 && dataStart + compressedSize <= buffer.length) {
        const raw = buffer.subarray(dataStart, dataStart + compressedSize)
        let data: Buffer
        if (method === 0) {
          data = Buffer.from(raw)
        } else if (method === 8) {
          data = inflateRaw(raw)
        } else {
          data = Buffer.alloc(0)
        }
        entries.push({ name: safeName, data })
      }
    }

    cursor = extraStart + extraLength + commentLength
  }

  return entries
}

function inflateRaw(data: Buffer): Buffer {
  try {
    return zlib.inflateRawSync(data)
  } catch {
    // Some archives carry a raw deflate stream without the final block marker.
    try {
      return zlib.inflateRawSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH })
    } catch {
      return Buffer.alloc(0)
    }
  }
}

function findEocd(buffer: Buffer): number {
  const start = Math.max(0, buffer.length - 0xffff - 22)
  for (let index = buffer.length - 22; index >= start; index -= 1) {
    if (buffer.readUInt32LE(index) === SIG_EOCD) return index
  }
  return -1
}

function findSignatureBackwards(buffer: Buffer, signature: number, from: number): number {
  for (let index = from - 4; index >= 0; index -= 1) {
    if (buffer.readUInt32LE(index) === signature) return index
  }
  return -1
}

function readZip64Extra(extra: Buffer): {
  uncompressedSize?: number
  compressedSize?: number
  localOffset?: number
} {
  let cursor = 0
  while (cursor + 4 <= extra.length) {
    const id = extra.readUInt16LE(cursor)
    const size = extra.readUInt16LE(cursor + 2)
    const body = extra.subarray(cursor + 4, cursor + 4 + size)
    if (id === 0x0001 && body.length >= 8) {
      let offset = 0
      const result: ReturnType<typeof readZip64Extra> = {}
      if (body.length >= offset + 8) {
        result.uncompressedSize = Number(body.readBigUInt64LE(offset))
        offset += 8
      }
      if (body.length >= offset + 8) {
        result.compressedSize = Number(body.readBigUInt64LE(offset))
        offset += 8
      }
      if (body.length >= offset + 8) {
        result.localOffset = Number(body.readBigUInt64LE(offset))
      }
      return result
    }
    cursor += 4 + size
  }
  return {}
}

function normalizeEntryName(name: string): string {
  const normalized = name.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized || normalized.endsWith('/')) return ''
  if (normalized.split('/').some((part) => part === '..' || part === '')) return ''
  if (/^[a-zA-Z]:/.test(normalized)) return ''
  return normalized
}
