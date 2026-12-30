import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

interface MddKeyEntry { key: string; offset: number; nextOffset: number }
interface MddRecordBlock { fileOffset: number; compressedSize: number; rawStart: number; rawSize: number }

const BLOCK_HEADER_SIZE = 8
const MAX_CACHE_BLOCKS = 3

function mimeForAudio(buffer: Buffer): string {
  if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg'
  if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'RIFF') return 'audio/wav'
  if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'fLaC') return 'audio/flac'
  return 'audio/mpeg'
}

/**
 * Minimal read-only reader for the official `.mdd` audio container.
 * MDD block layout (verified against v1.2.0):
 *   u32be headerXmlBytes | headerXml bytes | u32be adler
 *   u64be keyBlockCount, keyCount, keyInfoDecompressed, keyInfoBytes, keyBlockBytes
 *   u32be adler | key info block | key blocks | record header | record block info | record blocks
 * The `compressedSize` fields in block descriptors INCLUDE the 8-byte block header
 * (`u32le compressionType + u32be adler32`).
 */
export class MddReader {
  private fd?: number
  private keyIndex?: Map<string, MddKeyEntry>
  private keyList?: string[]
  private recordBlocks: MddRecordBlock[] = []
  private recordDataStart = 0
  private totalRawBytes = 0
  private cache = new Map<number, Buffer>()
  private header?: { keyCount: number; keyBlockCount: number; encrypted: boolean }

  constructor(readonly filePath: string) {}

  private open(): number {
    if (this.fd === undefined) this.fd = openSync(this.filePath, 'r')
    return this.fd
  }

  private readExactly(position: number, length: number): Buffer {
    const buffer = Buffer.alloc(length)
    const read = readSync(this.open(), buffer, 0, length, position)
    if (read !== length) throw new Error(`MDD 文件不完整（期望 ${length} 字节，实际读取 ${read} 字节）。`)
    return buffer
  }

  private parseHeader(): void {
    if (this.header) return
    const size = statSync(this.filePath).size
    if (size < 64) throw new Error('不是有效的 MDD 文件：文件过小。')
    const prefix = this.readExactly(0, 8)
    const headerBytes = prefix.readUInt32BE(0)
    if (headerBytes < 16 || headerBytes > 1_000_000) throw new Error('不是有效的 MDD 文件：头部长度异常。')
    const header = this.readExactly(4, headerBytes).toString('utf16le')
    // MDX files use <Dictionary ...>; official MDD audio files use <Library_Data ...>.
    if (!/<(?:Dictionary|Library_Data)\b/i.test(header)) throw new Error('不是有效的 MDD 文件：缺少 Dictionary / Library_Data 头部。')
    const encrypted = /Encrypted\s*=\s*"(?:Yes|1)"/i.test(header)
    const metaStart = 4 + headerBytes + 4
    const meta = this.readExactly(metaStart, 44)
    const keyBlockCount = Number(meta.readBigUInt64BE(0))
    const keyCount = Number(meta.readBigUInt64BE(8))
    const keyInfoDecompressed = Number(meta.readBigUInt64BE(16))
    const keyInfoBytes = Number(meta.readBigUInt64BE(24))
    const keyBlocksBytes = Number(meta.readBigUInt64BE(32))
    if (!keyBlockCount || !keyCount || keyInfoBytes < 8 || keyInfoBytes > 64 * 1024 * 1024 || keyBlocksBytes > size) {
      throw new Error('MDD 头部索引数据无效。')
    }
    const keyDataStart = metaStart + 44 + keyInfoBytes
    if (keyDataStart + keyBlocksBytes > size) throw new Error('MDD 文件不完整：索引区超出文件长度。')
    this.header = { keyCount, keyBlockCount, encrypted }
    if (encrypted) throw new Error('该 MDD 文件已加密，暂不支持。')

    const keyInfoBlock = this.readExactly(metaStart + 44, keyInfoBytes)
    const infoType = keyInfoBlock.readUInt32LE(0)
    if (infoType !== 2) throw new Error('暂不支持的 MDD 压缩格式。')
    const info = inflateSync(keyInfoBlock.subarray(BLOCK_HEADER_SIZE))
    if (info.length !== keyInfoDecompressed) throw new Error('MDD 词条索引解压长度不匹配。')

    const index = new Map<string, MddKeyEntry>()
    let infoOffset = 0
    let blockOffset = keyDataStart
    let id = 0
    let pending: Array<{ key: string; offset: number }> = []
    for (let block = 0; block < keyBlockCount; block++) {
      const entries = Number(info.readBigUInt64BE(infoOffset)); infoOffset += 8
      const headLength = info.readUInt16BE(infoOffset); infoOffset += 2 + (headLength + 1) * 2
      const tailLength = info.readUInt16BE(infoOffset); infoOffset += 2 + (tailLength + 1) * 2
      const compressedSize = Number(info.readBigUInt64BE(infoOffset)); infoOffset += 8
      const decompressedSize = Number(info.readBigUInt64BE(infoOffset)); infoOffset += 8
      if (compressedSize < BLOCK_HEADER_SIZE || blockOffset + compressedSize > size) throw new Error('MDD 索引块数据越界。')
      const blockHeader = this.readExactly(blockOffset, BLOCK_HEADER_SIZE)
      if (blockHeader.readUInt32LE(0) !== 2) throw new Error('暂不支持的 MDD 索引块压缩格式。')
      const raw = inflateSync(this.readExactly(blockOffset + BLOCK_HEADER_SIZE, compressedSize - BLOCK_HEADER_SIZE))
      if (raw.length !== decompressedSize) throw new Error('MDD 索引块解压长度不匹配。')
      blockOffset += compressedSize
      let cursor = 0
      for (let i = 0; i < entries; i++) {
        id = Number(raw.readBigUInt64BE(cursor)); cursor += 8
        const start = cursor
        while (cursor + 1 < raw.length && !(raw[cursor] === 0 && raw[cursor + 1] === 0)) cursor += 2
        const key = raw.subarray(start, cursor).toString('utf16le')
        cursor += 2
        pending.push({ key, offset: id })
      }
    }
    if (id === 0) throw new Error('MDD 索引为空。')

    // Record header: 4 x u64be then one (compressedSize, decompressedSize) pair per record block.
    const recordHeaderAt = keyDataStart + keyBlocksBytes
    if (recordHeaderAt + 32 > size) throw new Error('MDD 记录区超出文件长度。')
    const recordHeader = this.readExactly(recordHeaderAt, 32)
    const recordBlockCount = Number(recordHeader.readBigUInt64BE(0))
    const recordEntryCount = Number(recordHeader.readBigUInt64BE(8))
    const recordInfoSize = Number(recordHeader.readBigUInt64BE(16))
    const recordDataSize = Number(recordHeader.readBigUInt64BE(24))
    // Record blocks hold audio payloads and are independent from the key-index blocks.
    if (!recordBlockCount || recordEntryCount !== keyCount || recordInfoSize !== recordBlockCount * 16) {
      throw new Error('MDD 记录索引与词条索引不一致。')
    }
    const recordInfo = this.readExactly(recordHeaderAt + 32, recordInfoSize)
    const recordDataStart = recordHeaderAt + 32 + recordInfoSize
    if (recordDataStart + recordDataSize !== size) throw new Error('MDD 记录区长度与文件大小不一致。')
    let fileOffset = recordDataStart
    let rawStart = 0
    const blocks: MddRecordBlock[] = []
    for (let i = 0; i < recordBlockCount; i++) {
      const compressedSize = Number(recordInfo.readBigUInt64BE(i * 16))
      const rawSize = Number(recordInfo.readBigUInt64BE(i * 16 + 8))
      blocks.push({ fileOffset, compressedSize, rawStart, rawSize })
      fileOffset += compressedSize
      rawStart += rawSize
    }
    this.recordBlocks = blocks
    this.recordDataStart = recordDataStart
    this.totalRawBytes = rawStart

    pending.sort((a, b) => a.offset - b.offset)
    for (let i = 0; i < pending.length; i++) {
      const nextOffset = i + 1 < pending.length ? pending[i + 1].offset : this.totalRawBytes
      index.set(pending[i].key, { key: pending[i].key, offset: pending[i].offset, nextOffset })
    }
    this.keyIndex = index
    this.keyList = pending.map(item => item.key)
  }

  keyCount(): number {
    this.parseHeader()
    return this.header!.keyCount
  }

  hasKey(key: string): boolean {
    this.parseHeader()
    return this.keyIndex!.has(key)
  }

  keys(): string[] {
    this.parseHeader()
    return this.keyList ? [...this.keyList] : []
  }

  private findBlock(rawOffset: number): number {
    let low = 0, high = this.recordBlocks.length - 1
    while (low <= high) {
      const mid = (low + high) >> 1
      const block = this.recordBlocks[mid]
      if (rawOffset < block.rawStart) high = mid - 1
      else if (rawOffset >= block.rawStart + block.rawSize) low = mid + 1
      else return mid
    }
    return -1
  }

  private block(index: number): Buffer {
    const cached = this.cache.get(index)
    if (cached) {
      this.cache.delete(index); this.cache.set(index, cached)
      return cached
    }
    const block = this.recordBlocks[index]
    const header = this.readExactly(block.fileOffset, BLOCK_HEADER_SIZE)
    if (header.readUInt32LE(0) !== 2) throw new Error('暂不支持的 MDD 音频块压缩格式。')
    const raw = inflateSync(this.readExactly(block.fileOffset + BLOCK_HEADER_SIZE, block.compressedSize - BLOCK_HEADER_SIZE))
    if (raw.length !== block.rawSize) throw new Error('MDD 音频块解压长度不匹配。')
    this.cache.set(index, raw)
    if (this.cache.size > MAX_CACHE_BLOCKS) this.cache.delete(this.cache.keys().next().value!)
    return raw
  }

  /** Extract the bytes stored under one exact key, decompressing only the needed record blocks. */
  get(key: string): { data: Buffer; mime: string } | undefined {
    this.parseHeader()
    const entry = this.keyIndex!.get(key)
    if (!entry) return undefined
    let remaining = entry.nextOffset - entry.offset
    if (remaining <= 0) return undefined
    let cursor = entry.offset
    const parts: Buffer[] = []
    while (remaining > 0) {
      const blockIndex = this.findBlock(cursor)
      if (blockIndex < 0) return undefined
      const block = this.recordBlocks[blockIndex]
      const within = cursor - block.rawStart
      const take = Math.min(remaining, block.rawSize - within)
      parts.push(this.block(blockIndex).subarray(within, within + take))
      cursor += take
      remaining -= take
    }
    const data = parts.length === 1 ? parts[0] : Buffer.concat(parts)
    return { data, mime: mimeForAudio(data) }
  }

  close(): void {
    if (this.fd !== undefined) closeSync(this.fd)
    this.fd = undefined
    this.keyIndex = undefined
    this.keyList = undefined
    this.recordBlocks = []
    this.cache.clear()
    this.header = undefined
  }
}
