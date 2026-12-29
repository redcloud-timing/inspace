import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import * as yauzl from 'yauzl'
import * as yazl from 'yazl'

export const MAX_JSON_BYTES = 128 * 1024 * 1024
const MAX_TOTAL_BYTES = 4 * 1024 ** 3
const MAX_MEDIA_BYTES = 2 * 1024 ** 3
const allowedPath = /^(?:manifest\.json|schema\.json|README\.md|conversations\.json|cards\.json|learning-events\.json|materials\.json|attempts\.json|state\.json|preferences\.json|readable\/(?:conversations|cards)\/[a-f0-9-]{36}\.md|media\/[a-f0-9]{64}\.mp3)$/

export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
export async function writeZip(directory: string, names: string[], destination: string): Promise<void> {
  const zip = new yazl.ZipFile()
  const output = createWriteStream(destination, { flags: 'wx' })
  const done = pipeline(zip.outputStream, output)
  zip.on('error', error => (zip.outputStream as Readable).destroy(error))
  for (const name of names) zip.addFile(join(directory, name), name, { compress: !name.startsWith('media/') })
  zip.end()
  await done
}
/** Extract into a fresh private directory; never interpret archive names as arbitrary paths. */
export async function readZip(source: string, directory: string): Promise<Map<string, { bytes: number; sha256: string }>> {
  if ((await stat(source)).size > MAX_TOTAL_BYTES) throw new Error('迁移包超过初版的 4 GB 限制。')
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.open(source, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, file) => error ? reject(error) : resolve(file)))
  const files = new Map<string, { bytes: number; sha256: string }>()
  let total = 0, textTotal = 0
  await new Promise<void>((resolve, reject) => {
    const fail = (error: unknown) => { zip.close(); reject(error) }
    zip.on('error', fail)
    zip.on('end', resolve)
    zip.on('entry', (entry: yauzl.Entry) => {
      void (async () => {
        const name = entry.fileName
        if (!allowedPath.test(name) || files.has(name) || files.size >= 50000 || (entry.externalFileAttributes >>> 16 & 0xf000) === 0xa000 || (entry.generalPurposeBitFlag & 1)) throw new Error('迁移包包含不支持的路径、重复文件或加密文件。')
        const media = name.startsWith('media/'), limit = media ? MAX_MEDIA_BYTES : MAX_JSON_BYTES
        total += entry.uncompressedSize
        if (!media) textTotal += entry.uncompressedSize
        if (entry.uncompressedSize > limit || total > MAX_TOTAL_BYTES || textTotal > MAX_JSON_BYTES) throw new Error('迁移包展开后超过初版容量限制（文字 128 MB、单个音频 2 GB、总计 4 GB）。')
        const stream = await new Promise<NodeJS.ReadableStream>((ok, no) => zip.openReadStream(entry, (error, stream) => error ? no(error) : ok(stream)))
        const hash = createHash('sha256'); let bytes = 0
        const verify = new Transform({ transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length
          if (bytes > entry.uncompressedSize || bytes > limit) return callback(new Error('迁移包文件大小不匹配。'))
          hash.update(chunk); callback(null, chunk)
        } })
        const path = join(directory, name)
        await mkdir(dirname(path), { recursive: true })
        await pipeline(stream, verify, createWriteStream(path, { flags: 'wx' }))
        if (bytes !== entry.uncompressedSize) throw new Error('迁移包文件不完整。')
        files.set(name, { bytes, sha256: hash.digest('hex') })
        zip.readEntry()
      })().catch(fail)
    })
    zip.readEntry()
  })
  return files
}
