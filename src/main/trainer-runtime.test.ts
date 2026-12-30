import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Agent } from 'undici'
import { trainerStartupFailure } from './trainer-startup-error'

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))
import { TrainerRuntime, trainerAgentOptions } from './trainer-runtime'

class PythonChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  kill() { this.killed = true; return true }
  exit(code: number, error = '') {
    this.exitCode = code
    this.emit('exit', code, null)
    // Windows can report exit before the last stderr chunk is drained.
    this.stderr.write(error)
    this.emit('close', code, null)
  }
}

let root: string, runtime: TrainerRuntime, children: PythonChild[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'trainer-startup-test-'))
  const python = join(root, 'python.exe'); writeFileSync(python, 'fixture')
  vi.stubEnv('SPEAKHUB_TRAINER_PYTHON', python)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  children = []
  mocks.spawn.mockReset().mockImplementation(() => { const child = new PythonChild(); children.push(child); return child })
  runtime = new TrainerRuntime(root, root, () => ({}))
})
afterEach(() => { runtime.stop(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('trainer startup failure and recovery', () => {
  it('uses bundled binaries even with a developer interpreter override', async () => {
    const bin = join(root, 'runtime')
    mkdirSync(bin)
    writeFileSync(join(bin, 'python.exe'), 'fixture')
    runtime = new TrainerRuntime(root, root, () => ({}), true)
    const ready = runtime.start()
    children[0].stdout.write('{"port":12345}\n')
    await ready
    const [python, args, options] = mocks.spawn.mock.calls[0]
    expect(python).toBe(join(bin, 'python.exe'))
    expect(args).toContain(join(root, 'server.py'))
    expect(options.env.PATH.split(';')[0]).toBe(bin)
  })
  it('distinguishes missing dependencies, memory pressure and native DLL failures without leaking stderr', () => {
    const memory = trainerStartupFailure('OSError: [WinError 1455] secret-path secret-token https://private.invalid', 1, null)
    expect(memory.reason).toBe('memory'); expect(memory.message).toContain('内存')
    expect(memory.message).not.toMatch(/secret|private/)
    expect(trainerStartupFailure('ModuleNotFoundError: No module named torch', 1, null).reason).toBe('dependency')
    expect(trainerStartupFailure('DLL load failed: [WinError 126]', 1, null).reason).toBe('native-library')
    const permission = trainerStartupFailure('PermissionError: [WinError 5] 拒绝访问 C:/private/secret-token/media', 1, null)
    expect(permission.reason).toBe('permission'); expect(permission.retryable).toBe(false)
    expect(permission.message).toContain('写入权限'); expect(permission.message).not.toMatch(/private|secret-token/)
    expect(trainerStartupFailure('', -1073741801, null).reason).toBe('memory')
    expect(trainerStartupFailure('', -1073741819, null).message).toContain('0xc0000005')
  })
  it('waits for final stderr, avoids retrying missing packages and writes only safe diagnostics', async () => {
    const pending = runtime.start()
    const failed = expect(pending).rejects.toThrow('依赖缺失')
    children[0].exit(1, "ModuleNotFoundError: No module named 'torch'\nsecret-token https://private.invalid/video")
    await failed
    expect(children).toHaveLength(1)
    const log = readFileSync(join(root, 'runtime-diagnostics.jsonl'), 'utf8')
    expect(JSON.parse(log).reason).toBe('dependency')
    expect(log).not.toMatch(/secret|private|torch/)
  })
  it('shares one bounded recovery between concurrent callers and sends the API request only once', async () => {
    const first = runtime.request('/api/capabilities'), second = runtime.start()
    children[0].exit(-1073741819)
    await vi.waitFor(() => expect(children).toHaveLength(2), { timeout: 1500 })
    children[1].stdout.write('{"port":12345}\n')
    await expect(first).resolves.toEqual({}); await second
    expect(children).toHaveLength(2)
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/api/capabilities'))).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(root, 'runtime-diagnostics.jsonl'), 'utf8')).code).toBe(-1073741819)
  })
  it('stops after the second unexpected exit', async () => {
    const pending = runtime.start(), failed = expect(pending).rejects.toThrow('0x00000001')
    children[0].exit(1)
    await vi.waitFor(() => expect(children).toHaveLength(2), { timeout: 1500 })
    children[1].exit(1)
    await failed; expect(children).toHaveLength(2)
  })
  it('does not restart when the user cancels during recovery', async () => {
    const pending = runtime.start(), cancelled = expect(pending).rejects.toThrow('已取消')
    children[0].exit(1); runtime.stop()
    await cancelled; expect(children).toHaveLength(1)
  })
  it('preserves a real startup timeout instead of labelling internal cleanup as user cancellation', async () => {
    vi.useFakeTimers()
    const pending = runtime.start(), failed = expect(pending).rejects.toThrow('启动超时')
    await vi.advanceTimersByTimeAsync(30000)
    await failed
    expect(children).toHaveLength(1); expect(children[0].killed).toBe(true)
  })
  it('does not revive a cancelled runtime when an earlier health response arrives', async () => {
    let resolve!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(done => { resolve = done })))
    const pending = runtime.start(), cancelled = expect(pending).rejects.toThrow('已取消')
    children[0].stdout.write('{"port":12345}\n')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    runtime.stop(); resolve(new Response('{}'))
    await cancelled
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
    const retry = runtime.start()
    expect(children).toHaveLength(2); children[1].stdout.write('{"port":12346}\n')
    await retry
  })
  it('disables undici implicit five-minute timeouts for long trainer requests', async () => {
    const fetcher = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetcher)
    const ready = runtime.start()
    children[0].stdout.write('{"port":12345}\n')
    await ready
    await runtime.request('/api/capabilities')
    expect(trainerAgentOptions).toEqual({ headersTimeout: 0, bodyTimeout: 0 })
    expect(fetcher).toHaveBeenCalledTimes(2)
    const [url, init] = fetcher.mock.calls.at(-1) as unknown as [string, RequestInit & { dispatcher?: unknown }]
    expect(url).toBe('http://127.0.0.1:12345/api/capabilities')
    expect(init.dispatcher).toBeInstanceOf(Agent)
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })
})
