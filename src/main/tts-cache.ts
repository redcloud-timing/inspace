import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { cardAudioAccent, cardAudioTexts, cardAudioVoice } from '../shared/card-audio'
import type { LearningCard } from '../shared/learning-notebook'

const marksSchema = z.array(z.object({ w: z.string(), t: z.number().nonnegative(), d: z.number().nonnegative() })).max(100000)
const metadataSchema = z.object({ version: z.literal(1), mime: z.literal('audio/mpeg'), hash: z.string(), marks: marksSchema })
export interface TtsAudio { audio_b64: string; mime: string; marks: z.infer<typeof marksSchema> }
type Request = { text: string; accent: string; voice: string }
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const maxAudioBytes = 20 * 1024 * 1024
const maxMetadataBytes = 8 * 1024 * 1024
const cacheFile = /^([a-f0-9]{64})\.(mp3|json)(\.tmp)?$/
const isMp3 = (audio: Buffer) => audio.subarray(0, 3).toString('ascii') === 'ID3' || (audio.length > 1 && audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0)

/** One machine-local cache shared by background card preparation and interactive TTS.
 * Disk operations are serialized; synthesis stays outside that lock so clicks can
 * bypass unrelated queued cards. A cache hit never starts the Python runtime.
 */
export class TtsCache {
  private entries = new Map<string, { size: number; used: number }>()
  private initialized = false
  private io: Promise<unknown> = Promise.resolve()
  private inFlight = new Map<string, Promise<TtsAudio>>()
  private queue = new Map<string, Request>()
  private failures = new Map<string, number>()
  private timer?: ReturnType<typeof setTimeout>
  private worker?: Promise<void>
  private generation = 0
  private disposed = false
  private clearing = false

  constructor(readonly directory: string, private synthesize: (text: string, accent: string, voice: string, timeout: number) => Promise<TtsAudio>, readonly limitBytes = 500 * 1024 * 1024) {}

  private key(text: string, accent: string, voice: string): string {
    return digest(JSON.stringify([1, 'edge-tts', text.trim(), accent, voice, 1]))
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.io.then(action)
    this.io = task.catch(() => undefined)
    return task
  }
  private async remove(key: string): Promise<void> {
    await Promise.all(['mp3', 'json'].map(ext => rm(join(this.directory, `${key}.${ext}`), { force: true })))
    this.entries.delete(key)
  }
  private async prune(): Promise<void> {
    let size = [...this.entries.values()].reduce((total, entry) => total + entry.size, 0)
    if (size <= this.limitBytes) return
    for (const [key, entry] of [...this.entries].sort((a, b) => a[1].used - b[1].used)) {
      if (size <= this.limitBytes) break
      await this.remove(key); size -= entry.size
    }
  }
  private async initialize(): Promise<void> {
    if (this.initialized) return
    await mkdir(this.directory, { recursive: true })
    const files = await readdir(this.directory, { withFileTypes: true })
    const names = new Set(files.filter(file => file.isFile()).map(file => file.name))
    this.entries.clear()
    for (const name of names) {
      const match = cacheFile.exec(name)
      if (!match) continue
      const [, key, ext, temporary] = match
      if (temporary || !names.has(`${key}.${ext === 'mp3' ? 'json' : 'mp3'}`)) {
        await rm(join(this.directory, name), { force: true }); continue
      }
      if (ext !== 'mp3') continue
      const [audio, metadata] = await Promise.all([stat(join(this.directory, name)), stat(join(this.directory, `${key}.json`))])
      if (audio.size > maxAudioBytes || metadata.size > maxMetadataBytes) { await this.remove(key); continue }
      this.entries.set(key, { size: audio.size + metadata.size, used: audio.mtimeMs })
    }
    await this.prune()
    this.initialized = true
  }
  private async read(key: string): Promise<TtsAudio | undefined> {
    await this.initialize()
    if (!this.entries.has(key)) return
    try {
      const [audio, json] = await Promise.all([readFile(join(this.directory, `${key}.mp3`)), readFile(join(this.directory, `${key}.json`), 'utf8')])
      const metadata = metadataSchema.parse(JSON.parse(json))
      if (!isMp3(audio) || digest(audio) !== metadata.hash) throw new Error('Invalid cached audio')
      const now = new Date()
      // The stable sort in prune uses Map order to break ties within a clock tick.
      const entry = this.entries.get(key)!
      this.entries.delete(key)
      this.entries.set(key, { ...entry, used: now.getTime() })
      await utimes(join(this.directory, `${key}.mp3`), now, now).catch(() => undefined)
      return { audio_b64: audio.toString('base64'), mime: metadata.mime, marks: metadata.marks }
    } catch { await this.remove(key); return undefined }
  }
  private async write(key: string, data: TtsAudio): Promise<void> {
    await this.initialize()
    const audio = Buffer.from(data.audio_b64, 'base64')
    const json = JSON.stringify({ version: 1, mime: data.mime, hash: digest(audio), marks: data.marks })
    const size = audio.length + Buffer.byteLength(json)
    if (audio.length > maxAudioBytes || Buffer.byteLength(json) > maxMetadataBytes || size > this.limitBytes) return
    const file = join(this.directory, key)
    try {
      await writeFile(`${file}.mp3.tmp`, audio)
      await writeFile(`${file}.json.tmp`, json)
      await rename(`${file}.mp3.tmp`, `${file}.mp3`)
      await rename(`${file}.json.tmp`, `${file}.json`)
      this.entries.set(key, { size, used: Date.now() })
      await this.prune()
    } catch (error) { await this.remove(key); throw error }
    finally { await Promise.all(['mp3', 'json'].map(ext => rm(`${file}.${ext}.tmp`, { force: true }))) }
  }
  get(text: string, accent: string, voice: string, timeout = 120000): Promise<TtsAudio> {
    if (this.disposed || this.clearing) return Promise.reject(new Error('朗读准备已停止，请重试。'))
    text = text.trim()
    const key = this.key(text, accent, voice), generation = this.generation
    this.queue.delete(key)
    const existing = this.inFlight.get(key)
    if (existing) return existing
    const task = (async () => {
      const cached = await this.serial(() => this.read(key)).catch(() => undefined)
      if (generation !== this.generation) throw new Error('朗读准备已停止。')
      if (cached) return cached
      const data = await this.synthesize(text, accent, voice, timeout)
      if (generation !== this.generation) throw new Error('朗读准备已停止。')
      const marks = marksSchema.parse(data.marks)
      if (data.mime !== 'audio/mpeg' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.audio_b64) || !isMp3(Buffer.from(data.audio_b64, 'base64'))) throw new Error('朗读音频无效，请重试。')
      const result = { audio_b64: data.audio_b64, mime: data.mime, marks }
      // Cache storage failure must not prevent otherwise playable online audio.
      await this.serial(async () => { if (generation === this.generation) await this.write(key, result) }).catch(() => undefined)
      if (generation !== this.generation) throw new Error('朗读准备已停止。')
      return result
    })()
    this.inFlight.set(key, task)
    void task.finally(() => { if (this.inFlight.get(key) === task) this.inFlight.delete(key) }).catch(() => undefined)
    return task
  }
  prepareCards(cards: LearningCard[]): void {
    if (this.disposed || this.clearing) return
    // Book excerpts must only leave the device on explicit playback.
    cards = cards.filter(card => !card.bookSource)
    // All words first, then sentences; one background synthesis at a time.
    const texts = [...cards.filter(card => card.kind === 'word').map(card => card.title), ...cards.flatMap(cardAudioTexts)]
    for (const text of texts) {
      if (!text.trim()) continue
      const key = this.key(text, cardAudioAccent, cardAudioVoice)
      if (this.inFlight.has(key) || Date.now() - (this.failures.get(key) ?? 0) < 60000) continue
      this.queue.set(key, { text, accent: cardAudioAccent, voice: cardAudioVoice })
    }
    this.schedule()
  }
  private schedule(): void {
    if (this.disposed || this.clearing || this.timer || this.worker || !this.queue.size) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const generation = this.generation
      const worker = (async () => {
        while (this.queue.size && generation === this.generation) {
          const [key, request] = this.queue.entries().next().value!
          this.queue.delete(key)
          try { await this.get(request.text, request.accent, request.voice, 20000); this.failures.delete(key) }
          catch {
            if (generation !== this.generation) break
            if (this.failures.size >= 256) this.failures.delete(this.failures.keys().next().value!)
            this.failures.set(key, Date.now())
          }
        }
      })()
      this.worker = worker
      void worker.finally(() => { if (this.worker === worker) this.worker = undefined; this.schedule() }).catch(() => undefined)
    }, 25)
  }
  private cancel(): void {
    this.generation++; this.queue.clear(); this.inFlight.clear(); this.failures.clear()
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }
  async clear(): Promise<void> {
    this.clearing = true; this.cancel()
    try {
      await this.serial(async () => {
        await mkdir(this.directory, { recursive: true })
        // Delete only files owned by this cache, never a computed directory tree.
        for (const file of await readdir(this.directory, { withFileTypes: true })) {
          if (file.isFile() && cacheFile.test(file.name)) await rm(join(this.directory, file.name), { force: true })
        }
        this.entries.clear(); this.initialized = false
      })
    } finally { this.clearing = false }
  }
  dispose(): void { this.disposed = true; this.cancel() }
}
