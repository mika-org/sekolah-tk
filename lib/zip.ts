import { deflateRawSync } from 'node:zlib'

export interface ZipEntryInput {
  /** Path inside the ZIP archive using forward slashes, e.g. "TK A/Ahmad/Kartu Keluarga.pdf" */
  path: string
  data: Buffer | Uint8Array
  /** Optional modification date (defaults to now) */
  date?: Date
}

// Precompute standard IEEE 802.3 CRC-32 table
const CRC32_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC32_TABLE[i] = c >>> 0
}

function crc32(buffer: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()))
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const seconds = Math.floor(date.getSeconds() / 2)

  const dosTime = (hours << 11) | (minutes << 5) | seconds
  const dosDate = ((year - 1980) << 9) | (month << 5) | day
  return { dosTime, dosDate }
}

/**
 * Sanitizes a single folder or file name segment so it is safe on Windows, macOS, and Linux.
 */
export function sanitizeZipSegment(name: string, fallback = 'Tanpa Nama'): string {
  const cleaned = (name || '')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim()
  return cleaned.slice(0, 100) || fallback
}

// Extensions that are already compressed; store them without wasting CPU on deflate
const ALREADY_COMPRESSED_EXT = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'pdf',
  'zip',
  'rar',
  '7z',
  'docx',
  'xlsx',
  'pptx',
  'mp4',
  'mp3',
])

/**
 * Builds a standard ZIP archive buffer with UTF-8 filename support (bit 11 flag).
 */
export function buildZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localChunks: Buffer[] = []
  const centralChunks: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const normalizedPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '')
    const nameBytes = Buffer.from(normalizedPath, 'utf8')
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data)
    const crc = crc32(rawData)
    const { dosTime, dosDate } = toDosTimeDate(entry.date || new Date())

    const ext = normalizedPath.split('.').pop()?.toLowerCase() || ''
    const shouldCompress = rawData.length > 0 && !ALREADY_COMPRESSED_EXT.has(ext)
    let compressionMethod = 0 // 0 = STORE, 8 = DEFLATE
    let payload: Buffer = rawData

    if (shouldCompress) {
      const deflated = deflateRawSync(rawData, { level: 6 })
      if (deflated.length < rawData.length) {
        compressionMethod = 8
        payload = deflated
      }
    }

    // General purpose bit flag: bit 11 (0x0800) = UTF-8 encoded file name
    const generalFlag = 0x0800

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
    localHeader.writeUInt16LE(20, 4) // Version needed to extract (2.0)
    localHeader.writeUInt16LE(generalFlag, 6) // General purpose bit flag
    localHeader.writeUInt16LE(compressionMethod, 8) // Compression method
    localHeader.writeUInt16LE(dosTime, 10) // Last mod file time
    localHeader.writeUInt16LE(dosDate, 12) // Last mod file date
    localHeader.writeUInt32LE(crc, 14) // CRC-32
    localHeader.writeUInt32LE(payload.length, 18) // Compressed size
    localHeader.writeUInt32LE(rawData.length, 22) // Uncompressed size
    localHeader.writeUInt16LE(nameBytes.length, 26) // File name length
    localHeader.writeUInt16LE(0, 28) // Extra field length

    localChunks.push(localHeader, nameBytes, payload)

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // Central file header signature
    centralHeader.writeUInt16LE(20, 4) // Version made by
    centralHeader.writeUInt16LE(20, 6) // Version needed to extract
    centralHeader.writeUInt16LE(generalFlag, 8) // General purpose bit flag
    centralHeader.writeUInt16LE(compressionMethod, 10) // Compression method
    centralHeader.writeUInt16LE(dosTime, 12) // Last mod file time
    centralHeader.writeUInt16LE(dosDate, 14) // Last mod file date
    centralHeader.writeUInt32LE(crc, 16) // CRC-32
    centralHeader.writeUInt32LE(payload.length, 20) // Compressed size
    centralHeader.writeUInt32LE(rawData.length, 24) // Uncompressed size
    centralHeader.writeUInt16LE(nameBytes.length, 28) // File name length
    centralHeader.writeUInt16LE(0, 30) // Extra field length
    centralHeader.writeUInt16LE(0, 32) // File comment length
    centralHeader.writeUInt16LE(0, 34) // Disk number start
    centralHeader.writeUInt16LE(0, 36) // Internal file attributes
    centralHeader.writeUInt32LE(0, 38) // External file attributes
    centralHeader.writeUInt32LE(offset, 42) // Relative offset of local header

    centralChunks.push(centralHeader, nameBytes)

    offset += localHeader.length + nameBytes.length + payload.length
  }

  const centralDirectory = Buffer.concat(centralChunks)
  const endOfCentralDir = Buffer.alloc(22)
  endOfCentralDir.writeUInt32LE(0x06054b50, 0) // EOCD signature
  endOfCentralDir.writeUInt16LE(0, 4) // Number of this disk
  endOfCentralDir.writeUInt16LE(0, 6) // Disk where central directory starts
  endOfCentralDir.writeUInt16LE(entries.length, 8) // Entries on this disk
  endOfCentralDir.writeUInt16LE(entries.length, 10) // Total entries
  endOfCentralDir.writeUInt32LE(centralDirectory.length, 12) // Size of central directory
  endOfCentralDir.writeUInt32LE(offset, 16) // Offset of start of central directory
  endOfCentralDir.writeUInt16LE(0, 20) // ZIP file comment length

  return Buffer.concat([...localChunks, centralDirectory, endOfCentralDir])
}
