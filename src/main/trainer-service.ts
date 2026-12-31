import { app, dialog, ipcMain, safeStorage, protocol, session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs'
import { join, basename } from 'node:path'
import { Readable } from 'node:stream'
import { z } from 'zod'
import { splitTrainerText, assessmentSchema, trainerSentenceSchema, trainerSentenceGroups } from '../shared/trainer'
import { videoAddress, youtubeVideoId } from '../shared/video-login'
import { TrainerStore } from './trainer-store'
import { TrainerRuntime } from './trainer-runtime'
import { TtsCache } from './tts-cache'
import { VideoBrowserLogin } from './video-browser-login'
import type { LearningNotebook } from './learning-notebook'
import { TrainerNetworkBridge, TrainerNetworkSettingsStore } from './trainer-network'
import type { TrainerTaskProgress } from '../shared/trainer-task'

const uuid = z.string().uuid()
const text = z.string().trim().min(1).max(10000)
const mediaOptions = z.object({ start: z.number().nonnegative().optional(), end: z.number().positive().optional(), vocals: z.boolean() })
const validRange = (v: z.infer<typeof mediaOptions>) => (v.start === undefined && v.end === undefined) || (v.start !== undefined && v.end !== undefined && v.end > v.start)
const rangeError = '截取范围需要同时填写开始、结束时间，且结束晚于开始。'
export const videoInputSchema = mediaOptions.extend({ url: z.string().transform((value, ctx) => {
  try { return videoAddress(value) } catch (error) {
    ctx.addIssue({ code: 'custom', message: (error as Error).message })
    return z.NEVER
  }
}) }).refine(validRange, rangeError)
export function mediaRange(header: string | null, size: number): { start: number; end: number } | undefined {
  if (!header) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) throw new Error('range')
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (start < 0 || start >= size || end < start) throw new Error('range')
  return { start, end }
}
export class TrainerService {
  readonly runtime: TrainerRuntime
  readonly audioCache: TtsCache
  readonly videoLogin: VideoBrowserLogin
  private busy = false
  dataTransferBusy: () => boolean = () => false
  materialInUse: (id: string) => boolean = () => false
  get isBusy(): boolean { return this.busy || this.videoLogin.isActive }
  private configFile: string
  private network: TrainerNetworkSettingsStore
  private bridge?: TrainerNetworkBridge
  private task?: { id: string; started: number; producerSequence: number }
  private latestProgress?: TrainerTaskProgress
  constructor(readonly directory: string, private getStore: () => TrainerStore, private notebook: () => LearningNotebook, private owner: () => WebContents | undefined, private voiceBusy: () => boolean, resources = app.isPackaged ? join(process.resourcesPath, 'trainer') : join(app.getAppPath(), 'resources', 'trainer')) {
    mkdirSync(directory, { recursive: true }); this.configFile = join(directory, 'credentials.bin')
    this.runtime = new TrainerRuntime(resources, directory, () => this.credentials(), app.isPackaged)
    this.videoLogin = new VideoBrowserLogin(directory, {
      encrypt: value => { if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密存储不可用，视频登录信息没有保存。'); return safeStorage.encryptString(value) },
      decrypt: value => safeStorage.decryptString(value)
    })
    this.audioCache = new TtsCache(join(directory, 'tts-cache'), (text, accent, voice, timeout) => this.runtime.request('/api/tts', { text, accent, voice, rate: 1 }, timeout))
    this.network = new TrainerNetworkSettingsStore(directory, {
      encrypt: value => { if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密存储不可用，网络设置未保存。'); return safeStorage.encryptString(value) },
      decrypt: value => safeStorage.decryptString(value)
    })
    this.runtime.onStop = () => { void this.bridge?.close() }
    this.runtime.onProgress = progress => {
      if (!this.task || progress.taskId !== this.task.id || progress.sequence <= this.task.producerSequence || ['saving', 'completed', 'cancelled', 'failed'].includes(this.latestProgress?.stage || '')) return
      this.task.producerSequence = progress.sequence
      this.latestProgress = { ...progress, sequence: (this.latestProgress?.sequence || 0) + 1, elapsedSeconds: (Date.now()-this.task.started)/1000, networkRoute: this.latestProgress?.networkRoute }
    }
  }
  private stage(stage: TrainerTaskProgress['stage']): void {
    if (!this.task) return
    this.latestProgress = { taskId: this.task.id, stage, sequence: (this.latestProgress?.sequence || 0)+1, phase: (this.latestProgress?.phase || 0)+1,
      elapsedSeconds: (Date.now()-this.task.started)/1000, networkRoute: this.latestProgress?.networkRoute }
  }
  private cancelled(): boolean { return this.latestProgress?.stage === 'cancelled' }
  private async withTask<T>(network: boolean, work: (id: string, proxy?: string) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const task = { id: randomUUID(), started: Date.now(), producerSequence: 0 }; this.task = task; this.latestProgress = undefined; this.stage('starting')
      let bridge: TrainerNetworkBridge | undefined
      try {
        let proxy: string | undefined
        if (network) {
          const settings = this.network.get()
          const browserSession = session.fromPartition('trainer-network')
          if (settings.mode === 'auto') { await browserSession.setProxy({ mode: 'system' }); await browserSession.forceReloadProxyConfig() }
          bridge = new TrainerNetworkBridge(settings, url => browserSession.resolveProxy(url), route => {
            if (this.task === task && this.latestProgress) this.latestProgress.networkRoute = route
          })
          this.bridge = bridge; proxy = await bridge.start()
        }
        if (this.cancelled()) throw new Error('训练任务已取消。')
        const value = await work(task.id, proxy)
        if (this.cancelled()) throw new Error('训练任务已取消。')
        this.stage('completed'); return value
      } catch (error) {
        if (this.cancelled()) throw new Error('训练任务已取消。')
        this.stage('failed')
        if (bridge?.lastFailure && error instanceof Error && /HTTP (?:Error )?502|ffmpeg exited with code|fetch failed|无法连接视频的音频服务器|Unable to download/i.test(error.message)) throw new Error(bridge.lastFailure)
        throw error
      }
      finally { await bridge?.close(); if (this.bridge === bridge) this.bridge = undefined; if (this.task === task) this.task = undefined }
    })
  }
  private credentials(): { key?: string; region?: string } {
    if (!existsSync(this.configFile)) return {}
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统密钥存储不可用，无法读取发音评测配置。')
    return JSON.parse(safeStorage.decryptString(readFileSync(this.configFile)))
  }
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.isBusy) throw new Error('训练任务或网站登录正在处理，请先完成或取消。')
    this.busy = true
    try { return await work() } finally { this.busy = false }
  }
  register(): void {
    const handle = (name: string, action: (...args: any[]) => unknown) => ipcMain.handle(`trainer:${name}`, (event, ...args) => {
      if (event.sender !== this.owner() || event.senderFrame !== event.sender.mainFrame) throw new Error('训练接口仅供主窗口使用。')
      if (this.dataTransferBusy()) throw new Error('数据迁移正在处理，请稍后再操作。')
      return action(...args)
    })
    handle('list', () => this.getStore().list())
    handle('networkSettings', () => this.network.get())
    handle('saveNetworkSettings', value => { if (this.busy) throw new Error('请等待当前任务结束或先取消，再修改网络设置。'); return this.network.save(value) })
    handle('taskProgress', () => {
      const progress = this.latestProgress
      if (!progress) return
      const snapshot = { ...progress, elapsedSeconds: this.task ? (Date.now()-this.task.started)/1000 : progress.elapsedSeconds }
      // FFmpeg reports encoded output bytes. Only the bridge sees actual incoming traffic.
      if (progress.stage === 'downloading' && progress.processedSeconds !== undefined)
        snapshot.speedBytesPerSecond = this.bridge?.receiveSpeed()
      return snapshot
    })
    handle('health', () => this.runtime.request('/api/capabilities'))
    handle('cancel', () => { if (this.task) this.stage('cancelled'); this.runtime.stop() })
    const saveMedia = (result: any, offset: number, url?: string, originalTitle?: string) => {
      if (this.cancelled()) throw new Error('训练任务已取消。')
      this.stage('saving')
      const sentences = z.array(trainerSentenceSchema).min(1).max(20000).safeParse(
        Array.isArray(result?.sentences) ? result.sentences.map((s: object) => ({ ...s, id: randomUUID() })) : [])
      if (!sentences.success) throw new Error('未能生成有效的英语分句，请调整截取范围后重试。')
      const audio = z.string().regex(/^\/media\/[a-zA-Z0-9_.-]+\.mp3$/).safeParse(result.audio_url)
      if (!audio.success || !existsSync(join(this.directory, 'media', audio.data.slice(7)))) throw new Error('提取未生成原声音频，请重试。')
      const title = (originalTitle || result.title?.trim() || url || '本地原声').slice(0, 1000)
      return this.getStore().add({ title, kind: 'video', url, audio: audio.data.slice(7), sentences: sentences.data,
        source: result.source, vocals: result.vocals, offset, segmentationVersion: result.segmentationVersion })
    }
    handle('importLocalMedia', input => this.withTask(false, async task_id => {
      const options = mediaOptions.refine(validRange, rangeError).parse(input)
      const extensions = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'mp3', 'm4a', 'wav', 'aac', 'ogg', 'opus', 'flac']
      const chosen = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: '视频或音频', extensions }] })
      if (chosen.canceled || this.cancelled()) return
      const path = chosen.filePaths[0]
      if (!extensions.includes(path.split('.').pop()!.toLowerCase()) || !statSync(path).isFile()) throw new Error('请选择支持的音频或视频文件。')
      const result = await this.runtime.request('/api/local-audio', { ...options, task_id, path }, 30 * 60 * 1000)
      return saveMedia(result, options.start ?? 0)
    }))
    handle('importVideo', input => {
      const validated = videoInputSchema.safeParse(input)
      if (!validated.success) throw new Error(validated.error.issues[0].message)
      const parsed = validated.data, { url, start, end, vocals } = parsed
      const videoId = youtubeVideoId(url)
      // A prior clip can only supply its own measured interval, never a whole
      // video. Prefer the widest original to avoid repeated lossy transcoding.
      if (videoId && start !== undefined && end !== undefined) {
        const previous = this.getStore().list().materials.filter(m =>
          m.kind === 'video' && m.audio && m.url && !m.vocals && youtubeVideoId(m.url) === videoId &&
          m.offset <= start && m.offset + (m.sentences.at(-1)?.end ?? 0) >= end &&
          existsSync(join(this.directory, 'media', m.audio)))
          .sort((a, b) => (b.sentences.at(-1)?.end ?? 0) - (a.sentences.at(-1)?.end ?? 0))[0]
        if (previous?.audio) {
          const path = join(this.directory, 'media', previous.audio)
          return this.withTask(false, async task_id => {
            const result = await this.runtime.request('/api/local-audio', { task_id, path, vocals,
              start: start - previous.offset, end: end - previous.offset }, 30 * 60 * 1000)
            return saveMedia(result, start, url, previous.title)
          })
        }
      }
      return this.withTask(true, async (task_id, network_proxy) => {
        const cookie_text = this.videoLogin.cookieText(url)
        const result = await this.runtime.request('/api/extract', { ...parsed, task_id, network_proxy, ...(cookie_text ? { cookie_text } : {}) }, 30 * 60 * 1000)
        return saveMedia(result, start ?? 0, url)
      })
    })
    handle('realign', id => this.withTask(false, async task_id => {
      if (this.materialInUse(uuid.parse(id))) throw new Error('请先结束这份材料的 AI 陪练，再重新分句。')
      const target = this.getStore(), original = target.get(uuid.parse(id))
      if (!original.audio) throw new Error('只有视频原声材料可以重新分句。')
      const result = await this.runtime.request('/api/realign', { audio: original.audio, task_id,
        sentences: original.sentences.filter(s => s.start !== undefined).map(s => ({ text: s.text, start: s.start, end: s.end })) }, 30 * 60 * 1000)
      const sentences = z.array(trainerSentenceSchema).min(1).parse(result.sentences.map((s: object) => ({ ...s, id: randomUUID() })))
      if (this.latestProgress?.stage === 'cancelled') throw new Error('训练任务已取消。')
      this.stage('saving')
      return target.add({ title: (original.title.replace(/（重新分句）$/, '') + '（重新分句）').slice(0, 1000), kind: 'video',
        audio: original.audio, url: original.url, offset: original.offset, vocals: original.vocals, source: result.source,
        segmentationVersion: result.segmentationVersion, sentences })
    }))
    const addText = (value: string, title: string, kind: 'text' | 'document') => this.getStore().add({
      title: title.trim() || value.trim().slice(0, 60), kind, offset: 0,
      sentences: splitTrainerText(value).map(text => ({ id: randomUUID(), text }))
    })
    handle('importText', (value, title) => addText(z.string().trim().min(1).max(500000).parse(value), z.string().max(1000).parse(title), 'text'))
    handle('importDocument', () => this.exclusive(async () => {
      const chosen = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'PDF / Word', extensions: ['pdf', 'docx'] }] })
      if (chosen.canceled) return
      const file = chosen.filePaths[0]
      if (statSync(file).size > 50 * 1024 * 1024) throw new Error('文档请控制在 50 MB 以内。')
      const result = await this.runtime.upload('/api/extract-doc', 'doc', readFileSync(file), basename(file), 'application/octet-stream')
      return addText(z.string().max(500000).parse(result.text), basename(file), 'document')
    }))
    handle('progress', (id, progress) => this.getStore().progress(uuid.parse(id), progress))
    handle('remove', id => { const parsed = uuid.parse(id); if (this.materialInUse(parsed)) throw new Error('请先结束这份材料的 AI 陪练，再删除材料。'); return this.getStore().remove(parsed) })
    handle('attempt', input => this.getStore().attempt(input))
    handle('favorite', (id, sentenceId, term) => {
      const material = this.getStore().get(uuid.parse(id)), selected = material.sentences.find(s => s.id === uuid.parse(sentenceId))
      if (!selected) throw new Error('来源句子不存在。')
      const group = trainerSentenceGroups(material.sentences).find(g => g.chunks.some(c => c.id === selected.id))!
      const sentence = group.chunks[0]
      const title = term === undefined ? group.text : z.string().trim().min(1).max(500).parse(term)
      if (!group.text.toLowerCase().includes(title.toLowerCase())) throw new Error('收藏内容必须来自当前句子。')
      this.notebook().captureMaterial({ title: title.slice(0, 500), kind: term && !/\s/.test(title) ? 'word' : 'expression', example: group.text.slice(0, 1500), examplePinned: true,
        materialSource: { materialId: id, sentenceId: sentence.id, title: material.title, quote: group.text, url: material.url, start: sentence.start === undefined ? undefined : material.offset + sentence.start } })
    })
    handle('media', id => { const material = this.getStore().get(uuid.parse(id)); if (!material.audio) throw new Error('材料没有原声音频。'); return `speakhub-media://trainer/${material.id}` })
    handle('tts', (value, accent, voice) => this.audioCache.get(z.string().trim().min(1).max(500000).parse(value), z.enum(['en-US', 'en-GB']).parse(accent), z.string().regex(/^en-(US|GB)-[A-Za-z]+Neural$/).parse(voice)))
    handle('voices', () => this.runtime.request('/api/voices'))
    handle('segment', async (value, answer) => (await this.runtime.request('/api/segment', { text: z.string().max(10000).parse(value), answer: text.parse(answer) })).words)
    handle('ipa', async word => (await this.runtime.request('/api/ipa?word=' + encodeURIComponent(z.string().max(100).parse(word)))).ipa)
    handle('record', input => this.exclusive(async () => {
      if (this.voiceBusy()) throw new Error('请先结束 AI 对话，再进行录音跟读。')
      const value = z.object({ audio: z.instanceof(Uint8Array).refine(a => a.byteLength > 0 && a.byteLength <= 25 * 1024 * 1024), mime: z.enum(['audio/webm', 'audio/webm;codecs=opus', 'audio/ogg', 'audio/ogg;codecs=opus', 'audio/mp4']), reference: text, accent: z.enum(['en-US', 'en-GB']), engine: z.enum(['azure', 'whisper']) }).parse(input)
      const result = await this.runtime.upload(value.engine === 'azure' ? '/api/assess' : '/api/transcribe', 'audio', value.audio,
        'recording.' + (value.mime.includes('ogg') ? 'ogg' : value.mime.includes('mp4') ? 'm4a' : 'webm'), value.mime,
        { reference_text: value.reference, accent: value.accent }, 15 * 60 * 1000)
      return { text: result.text ?? result.recognized ?? '', assessment: value.engine === 'azure' ? assessmentSchema.parse(result) : undefined }
    }))
    handle('configureAzure', async (key, region) => {
      const value = z.object({ key: z.string().trim().min(1).max(500), region: z.string().regex(/^[a-z0-9-]{2,50}$/) }).parse({ key, region })
      if (!safeStorage.isEncryptionAvailable()) throw new Error('系统密钥存储不可用，配置没有保存。')
      await this.runtime.request('/api/config/azure', value)
      writeFileSync(this.configFile + '.tmp', safeStorage.encryptString(JSON.stringify(value))); renameSync(this.configFile + '.tmp', this.configFile)
    })
    handle('importCookies', async url => {
      if (this.isBusy) throw new Error('请先完成当前训练任务或网站登录。')
      const chosen = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: '登录 Cookie', extensions: ['txt'] }] })
      if (chosen.canceled) return false
      if (statSync(chosen.filePaths[0]).size > 2 * 1024 * 1024) throw new Error('Cookie 文件过大。')
      const value = readFileSync(chosen.filePaths[0], 'utf8')
      if (!/Netscape HTTP Cookie File|HTTP Cookie File/.test(value)) throw new Error('请选择 Netscape 格式的 cookies.txt。')
      if (this.isBusy) throw new Error('请先完成当前训练任务或网站登录。')
      if (this.videoLogin.importFile(loginUrl(url ?? ''), value)) return true
      writeFileSync(join(this.directory, 'cookies.txt'), value, { mode: 0o600 }); return true
    })
    const loginUrl = (value: unknown) => z.string().max(4000).parse(value)
    handle('videoLoginState', value => this.videoLogin.state(loginUrl(value)))
    handle('beginVideoLogin', value => { if (this.busy) throw new Error('请先完成当前训练任务。'); return this.videoLogin.begin(loginUrl(value)) })
    handle('completeVideoLogin', value => { if (this.busy) throw new Error('请先完成当前训练任务。'); return this.videoLogin.complete(loginUrl(value)) })
    handle('cancelVideoLogin', () => this.videoLogin.cancel())
    handle('clearVideoLogin', value => { if (this.busy) throw new Error('请先完成当前训练任务。'); return this.videoLogin.clear(loginUrl(value)) })
    protocol.handle('speakhub-media', request => {
      try {
        const url = new URL(request.url)
        if (url.hostname !== 'trainer') return new Response(null, { status: 404 })
        const material = this.getStore().get(uuid.parse(url.pathname.slice(1)))
        if (!material.audio) return new Response(null, { status: 404 })
        const file = join(this.directory, 'media', material.audio), size = statSync(file).size
        let range: ReturnType<typeof mediaRange>
        try { range = mediaRange(request.headers.get('range'), size) } catch { return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } }) }
        const headers: Record<string, string> = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'content-length': String(range ? range.end - range.start + 1 : size) }
        if (range) headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`
        return new Response(request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file, range)) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers })
      } catch { return new Response(null, { status: 404 }) }
    })
  }
}
