import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { Agent } from 'undici'
import { trainerTaskProgressSchema, type TrainerTaskProgress } from '../shared/trainer-task'
import { trainerStartupFailure, TrainerStartupExitError } from './trainer-startup-error'

// Node fetch's undici defaults abort a request after 5 minutes without response
// headers or body bytes. Extraction and transcription legitimately take longer
// and return only one JSON response, so their explicit AbortSignal is the
// deadline; the same agent also keeps loopback traffic away from env proxies.
export const trainerAgentOptions = { headersTimeout: 0, bodyTimeout: 0 } as const

/** Only main can call this service. The renderer receives neither its token nor its port. */
export class TrainerRuntime {
  onProgress: (progress: TrainerTaskProgress) => void = () => {}
  onStop: () => void = () => {}
  private child?: ChildProcessWithoutNullStreams
  private startup?: Promise<void>
  private base = ''
  private token = ''
  private generation = 0
  private agent = new Agent(trainerAgentOptions)
  constructor(private resources: string, private directory: string, private credentials: () => { key?: string; region?: string }, private packaged = false) {}
  async start(): Promise<void> {
    if (this.base) return
    if (this.startup) return this.startup
    const generation = this.generation
    const task = this.launchWithRetry(generation)
    this.startup = task
    try { await task } finally { if (this.startup === task) this.startup = undefined }
  }
  private async launchWithRetry(generation: number): Promise<void> {
    try { await this.launch(generation) } catch (error) {
      if (generation !== this.generation) throw new Error('训练任务已取消。')
      if (!(error instanceof TrainerStartupExitError) || !error.retryable) throw error
      // Retry only before any API request has been sent. Never replay extraction
      // or retry dependency failures/cancellation as though they were transient.
      await new Promise(resolve => setTimeout(resolve, 500))
      if (generation !== this.generation) throw new Error('训练任务已取消。')
      await this.launch(generation)
    }
  }
  private async launch(generation: number): Promise<void> {
    const runtime = join(this.resources, 'runtime')
    const python = this.packaged ? join(runtime, 'python.exe') : process.env.SPEAKHUB_TRAINER_PYTHON || join(this.resources, '.venv', 'Scripts', 'python.exe')
    if (!existsSync(python)) throw new Error(this.packaged ? '训练组件缺失，请重新安装 inspace。' : '训练运行环境尚未安装。请运行项目 scripts/setup-trainer.ps1 后重试。')
    const token = randomBytes(32).toString('hex'); this.token = token
    const credentials = this.credentials()
    const started = Date.now()
    let stderr = '', startupFinished = false
    const failure = (code: number | null, signal: string | null) => trainerStartupFailure(stderr, code, signal)
    const child = spawn(python, ['-B', '-u', join(this.resources, 'server.py')], {
      cwd: this.resources, windowsHide: true,
      env: { ...process.env, ...(this.packaged ? { PATH: runtime + ';' + process.env.PATH } : {}), PYTHONUTF8: '1', SPEAKHUB_TRAINER_DATA: this.directory, SPEAKHUB_TRAINER_TOKEN: token,
        AZURE_SPEECH_KEY: credentials.key ?? process.env.AZURE_SPEECH_KEY ?? '', AZURE_SPEECH_REGION: credentials.region ?? process.env.AZURE_SPEECH_REGION ?? 'southeastasia',
        HF_HOME: process.env.HF_HOME ?? (existsSync(join(homedir(), '.cache', 'huggingface', 'hub', 'models--Systran--faster-whisper-base.en')) ? join(homedir(), '.cache', 'huggingface') : join(this.directory, 'models')),
        TORCH_HOME: process.env.TORCH_HOME ?? (['955717e8-8726e21a.th', 'wav2vec2_fairseq_base_ls960_asr_ls960.pth'].some(file => existsSync(join(homedir(), '.cache', 'torch', 'hub', 'checkpoints', file))) ? join(homedir(), '.cache', 'torch') : join(this.directory, 'models', 'torch')) }
    })
    this.child = child
    try {
      const port = await new Promise<number>((resolve, reject) => {
        let buffer = '', settled = false
        const timer = setTimeout(() => finish(new Error('训练服务启动超时，请重试。')), this.packaged ? 90000 : 30000)
        const finish = (error?: Error, port?: number) => {
          if (settled) return; settled = true; clearTimeout(timer)
          if (error) reject(error); else resolve(port!)
        }
        child.stdout.on('data', chunk => {
          buffer += chunk.toString()
          if (buffer.length > 65536) buffer = ''
          for (;;) { const end = buffer.indexOf('\n'); if (end < 0) break; const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
            try {
              const data = JSON.parse(line)
              if (Number.isInteger(data.port) && data.port > 0 && data.port < 65536) finish(undefined, data.port)
              if (this.child === child && data.event === 'trainer-progress') {
                const progress = trainerTaskProgressSchema.safeParse(data)
                if (progress.success) this.onProgress(progress.data)
              }
            } catch { /* Only validated progress events cross into main. */ }
          }
        })
        child.stderr.on('data', chunk => {
          // Bounded and memory-only: only safe classifications are persisted.
          if (!startupFinished) stderr = (stderr + chunk.toString()).slice(-16384)
        })
        child.on('error', () => finish(new Error('无法启动 Python 训练服务，请检查运行环境。')))
        child.on('exit', () => { if (this.child === child) { this.child = undefined; this.base = ''; this.rotateAgent() } })
        // close follows stderr drainage, so a final import/DLL error is available.
        child.on('close', (code, signal) => {
          if (generation !== this.generation) { finish(new Error('训练任务已取消。')); return }
          const details = failure(code, signal)
          if (!startupFinished || code !== 0) {
            try { appendFileSync(join(this.directory, 'runtime-diagnostics.jsonl'), JSON.stringify({
              at: new Date().toISOString(), event: 'trainer-exit', phase: startupFinished ? 'running' : 'starting',
              code, signal, reason: details.reason, elapsedMs: Date.now() - started
            }) + '\n') } catch { /* Diagnostics cannot prevent startup recovery. */ }
          }
          finish(new TrainerStartupExitError(details))
        })
      })
      const base = `http://127.0.0.1:${port}`
      for (let i = 0; i < 100; i++) {
        if (generation !== this.generation || child.killed) throw new Error('训练任务已取消。')
        if (child.exitCode !== null) throw new TrainerStartupExitError(failure(child.exitCode, child.signalCode))
        try { const response = await fetch(base + '/api/health', { headers: { 'x-speakhub-token': token }, signal: AbortSignal.timeout(1000), dispatcher: this.agent } as RequestInit & { dispatcher: Agent }); if (response.ok) {
          if (generation !== this.generation || child.killed) throw new Error('训练任务已取消。')
          if (child.exitCode !== null) throw new TrainerStartupExitError(failure(child.exitCode, child.signalCode))
          startupFinished = true; stderr = ''; this.base = base; return
        } } catch (error) { if (error instanceof TrainerStartupExitError || generation !== this.generation) throw error /* Wait for uvicorn readiness. */ }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      throw new Error('训练服务未就绪，请重试。')
    } catch (error) {
      if (this.child === child) {
        this.child = undefined; this.base = ''
        this.terminate(child)
        this.rotateAgent()
      }
      throw error
    }
  }
  async request(path: string, body?: unknown, timeout = 120000): Promise<any> {
    const response = await this.fetch(path, body === undefined ? undefined : JSON.stringify(body), timeout)
    return this.json(response)
  }
  async upload(path: string, field: 'audio' | 'doc', bytes: Uint8Array, filename: string, mime: string, fields: Record<string, string> = {}, timeout = 120000): Promise<any> {
    // Electron's main-process Blob implementation can stall Node fetch FormData serialization.
    // Serialize bounded uploads directly; never mix Chromium Blob streams into Node fetch.
    const boundary = 'speakhub-' + randomBytes(24).toString('hex')
    const safeName = filename.replace(/[\r\n"\\]/g, '_')
    const chunks: Buffer[] = []
    for (const [name, value] of Object.entries(fields)) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${safeName}"\r\nContent-Type: ${mime}\r\n\r\n`), Buffer.from(bytes), Buffer.from(`\r\n--${boundary}--\r\n`))
    const response = await this.fetch(path, new Uint8Array(Buffer.concat(chunks)), timeout, { 'content-type': `multipart/form-data; boundary=${boundary}` })
    return this.json(response)
  }
  private async json(response: Response): Promise<any> {
    const result = await response.json()
    if (!response.ok || result.ok === false) throw new Error(result.message || result.error || '训练处理失败，请重试。')
    return result
  }
  async fetch(path: string, body?: BodyInit, timeout = 120000, headers: Record<string, string> = {}): Promise<Response> {
    await this.start()
    const init: RequestInit & { dispatcher: Agent } = { method: body === undefined ? 'GET' : 'POST', body,
      headers: { 'x-speakhub-token': this.token, ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}), ...headers },
      signal: AbortSignal.timeout(timeout), dispatcher: this.agent }
    return fetch(this.base + path, init)
  }
  stop(): void {
    this.onStop()
    this.generation++; this.base = ''; this.startup = undefined; this.rotateAgent()
    const child = this.child; this.child = undefined
    if (!child) return
    this.terminate(child)
  }
  private rotateAgent(): void {
    const previous = this.agent
    this.agent = new Agent(trainerAgentOptions)
    void previous.destroy().catch(() => undefined)
  }
  private terminate(child: ChildProcessWithoutNullStreams): void {
    child.stdin.end()
    if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
    else child.kill()
  }
}
