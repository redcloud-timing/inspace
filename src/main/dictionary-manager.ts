import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, closeSync, renameSync, rmSync, statSync } from 'node:fs'
import { createWriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import * as yauzl from 'yauzl'
import {
  DICTIONARY_ATTRIBUTION, DICTIONARY_LICENSE, DICTIONARY_MISSING_MESSAGE, DICTIONARY_SOURCE_URL,
  type DictionaryAssetKind, type DictionaryAssetStatus, type DictionaryAudioRequest,
  type DictionaryAudioResponse, type DictionaryImportResult, type DictionaryLookupResponse, type DictionaryStatus
} from '../shared/dictionary'
import { MddReader } from './mdd-reader'
import { OpenLearnerDictionary } from './open-learner-dictionary'

export interface DictionaryManagerOptions {
  /** Directory owned by the app for downloaded/imported dictionary assets (e.g. userData/dictionary). */
  dataDir: string
  /** Optional directory shipped with the app (read-only fallback). */
  bundledDir?: string
}

interface AssetPaths { text: string; audio: string; examples: string }

const ASSET_FILES: Record<DictionaryAssetKind, string> = {
  text: 'open-learner-dict.sqlite',
  audio: 'open-learner-dict.mdd',
  examples: 'open-learner-dict.examples.mdd'
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function extractZipEntry(zipPath: string, dest: string, matches: (name: string) => boolean, missingMessage: string): Promise<string> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(zipPath, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, file) => error ? reject(new Error(`无法打开压缩包：${error.message}`)) : resolve(file))
  )
  try {
    return await new Promise<string>((resolve, reject) => {
      let found = false
      let settled = false
      const fail = (error: unknown) => { if (!settled) { settled = true; reject(error instanceof Error ? error : new Error(String(error))) } }
      zip.on('error', fail)
      zip.on('end', () => { if (!settled) { settled = true; reject(new Error(missingMessage)) } })
      zip.on('entry', (entry: yauzl.Entry) => {
        const name = entry.fileName.replace(/\\/g, '/')
        if (found || name.endsWith('/') || !matches(name)) { zip.readEntry(); return }
        found = true
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) { fail(error ?? new Error('无法读取压缩包内容。')); return }
          pipeline(stream, createWriteStream(dest)).then(() => {
            if (!settled) { settled = true; resolve(name) }
          }).catch(fail)
        })
      })
      zip.readEntry()
    })
  } finally {
    zip.close()
  }
}

function fileSize(path: string | undefined): number | undefined {
  if (!path) return undefined
  try { return statSync(path).size } catch { return undefined }
}

function mtime(path: string | undefined): string | undefined {
  if (!path) return undefined
  try { return statSync(path).mtime.toISOString() } catch { return undefined }
}

/**
 * Owns dictionary assets separately from user learning data. Text and audio can be
 * installed, replaced or removed independently; favorites/review data are never touched.
 */
export class DictionaryManager {
  readonly dataDir: string
  readonly bundledDir?: string
  private dictionary?: OpenLearnerDictionary
  private dictionaryPath?: string
  private audioReader?: MddReader
  private audioPath?: string
  private examplesReader?: MddReader
  private examplesPath?: string

  constructor(options: DictionaryManagerOptions) {
    this.dataDir = options.dataDir
    this.bundledDir = options.bundledDir
  }

  private paths(): AssetPaths {
    const installed = join(this.dataDir, 'assets')
    const bundled = this.bundledDir ? join(this.bundledDir, 'assets') : undefined
    const pick = (kind: DictionaryAssetKind): string | undefined => {
      const fileName = ASSET_FILES[kind]
      const user = join(installed, fileName)
      if (existsSync(user)) return user
      if (bundled) {
        const shipped = join(bundled, fileName)
        if (existsSync(shipped)) return shipped
      }
      return undefined
    }
    return { text: pick('text') ?? '', audio: pick('audio') ?? '', examples: pick('examples') ?? '' }
  }

  private resolveAssetFile(kind: DictionaryAssetKind): { active?: string; installedPath: string } {
    const paths = this.paths()
    return { active: paths[kind] || undefined, installedPath: join(this.dataDir, 'assets', ASSET_FILES[kind]) }
  }

  private resetText(): void { this.dictionary?.close(); this.dictionary = undefined; this.dictionaryPath = undefined }
  private resetAudio(): void { this.audioReader?.close(); this.audioReader = undefined; this.audioPath = undefined }
  private resetExamples(): void { this.examplesReader?.close(); this.examplesReader = undefined; this.examplesPath = undefined }

  close(): void { this.resetText(); this.resetAudio(); this.resetExamples() }

  hasTextDictionary(): boolean {
    const path = this.paths().text
    if (!path) return false
    try {
      if (!this.dictionary || this.dictionaryPath !== path) {
        this.resetText()
        this.dictionary = new OpenLearnerDictionary(path)
        this.dictionaryPath = path
      }
      this.dictionary.validateSchema()
      return true
    } catch {
      return false
    }
  }

  private dictionaryInstance(): OpenLearnerDictionary | undefined {
    const path = this.paths().text
    if (!path) return undefined
    if (!this.dictionary || this.dictionaryPath !== path) {
      this.resetText()
      this.dictionary = new OpenLearnerDictionary(path)
      this.dictionaryPath = path
    }
    return this.dictionary
  }

  lookup(raw: string): DictionaryLookupResponse {
    const query = raw.trim()
    let dictionary: OpenLearnerDictionary | undefined
    try { dictionary = this.dictionaryInstance() } catch (error) {
      throw this.textFailure(error)
    }
    if (!dictionary) {
      return {
        found: false, query, normalizedQuery: query.toLowerCase(), entries: [], suggestions: [],
        missingTextDictionary: true,
        attribution: DICTIONARY_ATTRIBUTION, license: DICTIONARY_LICENSE,
        message: DICTIONARY_MISSING_MESSAGE
      }
    }
    try { return dictionary.lookup(raw) } catch (error) { throw this.textFailure(error) }
  }

  private textFailure(error: unknown): Error {
    const detail = describeError(error)
    if (detail.includes('Open Learner Dict') || detail.includes('词库版本')) {
      return new Error(`${detail} 请在设置 → 本地词典中重新导入 Open Learner Dict 1.1.0 或更高版本的 SQLite 词库。`)
    }
    return new Error(`文字词库读取失败：${detail}。请在设置 → 本地词典中重新导入 Open Learner Dict 的 SQLite 词库。`)
  }

  audio(request: DictionaryAudioRequest): DictionaryAudioResponse {
    const key = typeof request?.audioKey === 'string' ? request.audioKey : ''
    if (!key || key.length > 256 || !/^\\(uk|us|ex|col)\\[a-z0-9_.\-]+\.(mp3|ogg|wav|flac)$/i.test(key)) {
      return { found: false, message: '无效的发音请求。' }
    }
    const paths = this.paths()
    const useExamples = key.startsWith('\\ex\\') || key.startsWith('\\col\\')
    const path = useExamples ? paths.examples : paths.audio
    const label = useExamples ? '例句/搭配音频' : '离线发音'
    if (!path) return { found: false, message: `${label}资源未安装。可在设置 → 本地词典中导入音频 MDD，文字查词不受影响。` }
    try {
      let reader: MddReader
      if (useExamples) {
        if (!this.examplesReader || this.examplesPath !== path) { this.resetExamples(); this.examplesReader = new MddReader(path); this.examplesPath = path }
        reader = this.examplesReader
      } else {
        if (!this.audioReader || this.audioPath !== path) { this.resetAudio(); this.audioReader = new MddReader(path); this.audioPath = path }
        reader = this.audioReader
      }
      const result = reader.get(key)
      if (!result) return { found: false, message: `${label}资源中没有这条发音。` }
      return { found: true, dataBase64: result.data.toString('base64'), mime: result.mime }
    } catch (error) {
      return { found: false, message: `${label}读取失败：${describeError(error)}` }
    }
  }

  status(): DictionaryStatus {
    const paths = this.paths()
    const assetsDir = join(this.dataDir, 'assets')
    const text = this.textStatus(paths.text)
    const audio = this.audioStatus(paths.audio, 'audio')
    const examples = this.audioStatus(paths.examples, 'examples')
    return {
      text, audio, examples,
      license: DICTIONARY_LICENSE, attribution: DICTIONARY_ATTRIBUTION, sourceUrl: DICTIONARY_SOURCE_URL,
      dataDir: assetsDir, bundled: Boolean(paths.text && this.bundledDir && paths.text.startsWith(this.bundledDir))
    }
  }

  private textStatus(path: string): DictionaryAssetStatus {
    if (!path) return { installed: false, license: DICTIONARY_LICENSE, attribution: DICTIONARY_ATTRIBUTION, source: DICTIONARY_SOURCE_URL }
    try {
      const db = new OpenLearnerDictionary(path)
      db.validateSchema()
      const meta = db.meta()
      db.close()
      const entries = Number(meta.core || 0) + Number(meta.gloss || 0)
      return {
        installed: true, path, version: meta.version, sizeBytes: fileSize(path), updatedAt: mtime(path),
        entryCount: entries, license: meta.license || DICTIONARY_LICENSE, attribution: DICTIONARY_ATTRIBUTION, source: DICTIONARY_SOURCE_URL
      }
    } catch (error) {
      return { installed: false, path, sizeBytes: fileSize(path), updatedAt: mtime(path), error: describeError(error), license: DICTIONARY_LICENSE, attribution: DICTIONARY_ATTRIBUTION }
    }
  }

  private audioStatus(path: string, _kind: 'audio' | 'examples'): DictionaryAssetStatus {
    if (!path) return { installed: false, license: DICTIONARY_LICENSE, attribution: DICTIONARY_ATTRIBUTION, source: DICTIONARY_SOURCE_URL }
    try {
      const reader = new MddReader(path)
      const count = reader.keyCount()
      reader.close()
      return { installed: true, path, sizeBytes: fileSize(path), updatedAt: mtime(path), audioCount: count, license: DICTIONARY_LICENSE, attribution: DICTIONARY_ATTRIBUTION, source: DICTIONARY_SOURCE_URL }
    } catch (error) {
      return { installed: false, path, sizeBytes: fileSize(path), updatedAt: mtime(path), error: describeError(error), license: DICTIONARY_LICENSE, attribution: DICTIONARY_ATTRIBUTION }
    }
  }

  /**
   * Import a user-selected SQLite / MDD file or an official zip release. The candidate is
   * validated completely before the currently active asset is replaced; a failed import
   * leaves the existing dictionary untouched. Only the dictionary asset directory is changed.
   */
  async importAsset(kind: DictionaryAssetKind, sourcePath: string): Promise<DictionaryImportResult> {
    if (!ASSET_FILES[kind]) throw new Error('不支持的词库资源类型。')
    if (!sourcePath || !existsSync(sourcePath)) throw new Error('所选文件不存在或无法读取。')
    const stat = statSync(sourcePath)
    if (!stat.isFile()) throw new Error('请选择要导入的词库文件。')
    const assetsDir = join(this.dataDir, 'assets')
    mkdirSync(assetsDir, { recursive: true })
    const installedPath = join(assetsDir, ASSET_FILES[kind])
    const stagingDir = mkdtempSync(join(tmpdir(), 'inspace-dictionary-'))
    const stagedFile = join(stagingDir, 'candidate.asset')
    try {
      const lower = basename(sourcePath).toLowerCase()
      if (lower.endsWith('.zip')) {
        const matches = kind === 'text'
          ? (name: string) => /\.(sqlite|sqlite3|db)$/i.test(name)
          : (name: string) => /\.mdd$/i.test(name)
        const missing = kind === 'text'
          ? '压缩包中没有找到 SQLite 文字词库文件（.sqlite / .db）。'
          : '压缩包中没有找到 MDD 音频文件（.mdd）。'
        await extractZipEntry(sourcePath, stagedFile, matches, missing)
      } else {
        const extension = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : ''
        if (kind === 'text' && !['.sqlite', '.sqlite3', '.db'].includes(extension)) throw new Error('请选择 Open Learner Dict 的 SQLite 文字词库（.sqlite / .db）或其压缩包。')
        if (kind !== 'text' && extension !== '.mdd') throw new Error('请选择离线音频 MDD 文件（.mdd）或其压缩包。')
        copyFileSync(sourcePath, stagedFile)
      }
      if (kind === 'text') {
        const probe = new OpenLearnerDictionary(stagedFile)
        try {
          probe.validateSchema()
        } catch (error) {
          throw new Error(`不是有效的 Open Learner Dict 文字词库：${describeError(error)}`)
        } finally { probe.close() }
      } else {
        const reader = new MddReader(stagedFile)
        try {
          const count = reader.keyCount()
          if (count <= 0) throw new Error('音频索引为空。')
        } catch (error) { throw new Error(`不是有效的 MDD 音频文件：${describeError(error)}`) }
        finally { reader.close() }
      }
      // Stage on the destination volume, then swap with backup/rollback.
      const stagingTarget = `${installedPath}.${process.pid}.${Date.now()}.staging`
      copyFileSync(stagedFile, stagingTarget)
      // Release read-only file handles before replacing assets (Windows locks open files).
      if (kind === 'text') this.resetText()
      else if (kind === 'audio') this.resetAudio()
      else this.resetExamples()
      const backup = `${installedPath}.backup`
      rmSync(backup, { force: true })
      const hadExisting = existsSync(installedPath)
      if (hadExisting) renameSync(installedPath, backup)
      try {
        renameSync(stagingTarget, installedPath)
      } catch (error) {
        if (hadExisting && existsSync(backup)) renameSync(backup, installedPath)
        rmSync(stagingTarget, { force: true })
        throw error
      }
      if (existsSync(backup)) rmSync(backup, { force: true })
      const label = kind === 'text' ? '文字词库' : kind === 'audio' ? '离线发音' : '例句/搭配音频'
      return { status: this.status(), imported: kind, message: `${label}已导入。` }
    } finally {
      rmSync(stagingDir, { recursive: true, force: true })
      rmSync(join(assetsDir, `.${ASSET_FILES[kind]}.import-check`), { force: true })
    }
  }

  removeAsset(kind: DictionaryAssetKind): DictionaryStatus {
    if (!ASSET_FILES[kind]) throw new Error('不支持的词库资源类型。')
    const installedPath = join(this.dataDir, 'assets', ASSET_FILES[kind])
    // Close any cached reader first so Windows allows removing the file.
    if (kind === 'text') this.resetText()
    else if (kind === 'audio') this.resetAudio()
    else this.resetExamples()
    if (existsSync(installedPath)) rmSync(installedPath, { force: true })
    return this.status()
  }

  /** Reads just the magic bytes of an asset to validate accessibility for diagnostics. */
  inspectMagic(path: string): string {
    if (!path) return ''
    let fd: number | undefined
    try {
      fd = openSync(path, 'r')
      const buffer = Buffer.alloc(8)
      readSync(fd, buffer, 0, 8, 0)
      return buffer.toString('hex')
    } catch { return '' } finally { if (fd !== undefined) closeSync(fd) }
  }
}
