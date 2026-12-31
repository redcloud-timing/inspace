import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), resolveProxy: vi.fn(async () => 'DIRECT'), reload: vi.fn(async () => {}), setProxy: vi.fn(async () => {}) }))
vi.mock('electron', () => ({ app: {}, protocol: { handle: () => {} }, dialog: {},
  ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => mocks.handlers.set(name, handler) },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(Buffer.from(s).toString('base64')), decryptString: (b: Buffer) => Buffer.from(b.toString(), 'base64').toString() },
  session: { fromPartition: () => ({ setProxy: mocks.setProxy, resolveProxy: mocks.resolveProxy, forceReloadProxyConfig: mocks.reload }) }
}))
import { TrainerService } from './trainer-service'
import { TrainerStore } from './trainer-store'
import { TrainerNetworkBridge } from './trainer-network'
import { LearningNotebook } from './learning-notebook'
import type { WebContents } from 'electron'

let root: string, service: TrainerService, store: TrainerStore
const owner = { mainFrame: {} } as WebContents
const call = (name: string, ...args: unknown[]) => mocks.handlers.get(`trainer:${name}`)!({ sender: owner, senderFrame: owner.mainFrame }, ...args)
beforeEach(() => {
  mocks.handlers.clear(); mocks.resolveProxy.mockClear(); mocks.reload.mockClear(); mocks.setProxy.mockClear()
  root = mkdtempSync(join(tmpdir(), 'trainer-task-test-')); mkdirSync(join(root, 'media')); writeFileSync(join(root, 'media', 'fixture.mp3'), 'isolated audio')
  store = new TrainerStore(root)
  service = new TrainerService(root, () => store, () => new LearningNotebook(root), () => owner, () => false, 'resources')
  vi.spyOn(TrainerNetworkBridge.prototype, 'start').mockResolvedValue('http://private-task-token@127.0.0.1:9999')
  vi.spyOn(TrainerNetworkBridge.prototype, 'close').mockResolvedValue()
  vi.spyOn(service.runtime, 'stop').mockImplementation(() => service.runtime.onStop())
  service.register()
})
afterEach(() => { service.runtime.stop(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })
const result = () => ({ title: 'Network task', audio_url: '/media/fixture.mp3', source: 'whisper', segmentationVersion: 1, sentences: [{ text: 'Hello.', start: 0, end: 1, words: [{ w: 'Hello.', t: 0, d: 1 }], timing: 'recognized' }] })
describe('trainer network settings and task lifecycle', () => {
  it('persists task settings and restricts every new IPC to the owner main frame', () => {
    const settings = { mode: 'proxy', proxyUrl: 'http://user:password@localhost:7897', showProgress: false }
    expect(call('saveNetworkSettings', settings)).toEqual(settings); expect(call('networkSettings')).toEqual(settings)
    for (const name of ['taskProgress', 'networkSettings', 'saveNetworkSettings']) {
      expect(() => mocks.handlers.get(`trainer:${name}`)!({ sender: owner, senderFrame: {} })).toThrow('仅供主窗口')
    }
  })
  it('rejects stale events and only completes after validated material storage', async () => {
    let finish!: (value: ReturnType<typeof result>) => void
    const request = vi.spyOn(service.runtime, 'request').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const pending = call('importVideo', { url: 'https://video.invalid/watch', vocals: false })
    await vi.waitFor(() => expect(request).toHaveBeenCalled())
    const body = request.mock.calls[0][1] as { task_id: string; network_proxy: string }
    expect(body.network_proxy).toContain('private-task-token')
    service.runtime.onProgress({ taskId: randomUUID(), sequence: 100, phase: 1, stage: 'downloading', percent: 90 })
    expect(call('taskProgress').stage).toBe('starting')
    service.runtime.onProgress({ taskId: body.task_id, sequence: 3, phase: 1, stage: 'downloading', percent: 40 })
    service.runtime.onProgress({ taskId: body.task_id, sequence: 2, phase: 1, stage: 'downloading', percent: 10 })
    expect(call('taskProgress').percent).toBe(40)
    const speed = vi.spyOn(TrainerNetworkBridge.prototype, 'receiveSpeed').mockReturnValue(512000)
    service.runtime.onProgress({ taskId: body.task_id, sequence: 4, phase: 1, stage: 'downloading', speedBytesPerSecond: 9000 })
    expect(call('taskProgress').speedBytesPerSecond).toBe(9000)
    expect(speed).not.toHaveBeenCalled()
    service.runtime.onProgress({ taskId: body.task_id, sequence: 5, phase: 1, stage: 'downloading', processedSeconds: 13, speedBytesPerSecond: 5000 })
    expect(call('taskProgress').speedBytesPerSecond).toBe(512000)
    speed.mockReturnValue(undefined)
    expect(call('taskProgress').speedBytesPerSecond).toBeUndefined()
    expect(JSON.stringify(call('taskProgress'))).not.toContain('private-task-token')
    expect(() => call('saveNetworkSettings', { mode: 'system', proxyUrl: '', showProgress: true })).toThrow('当前任务')
    finish(result()); const material = await pending
    expect(store.get(material.id).sentences).toHaveLength(1); expect(call('taskProgress').stage).toBe('completed')
    service.runtime.onProgress({ taskId: body.task_id, sequence: 10, phase: 2, stage: 'aligning', percent: 100 })
    expect(call('taskProgress').stage).toBe('completed'); expect(mocks.reload).toHaveBeenCalledOnce()
  })
  it('cancels in-flight work and refuses a late successful response without storing a material', async () => {
    let finish!: (value: ReturnType<typeof result>) => void
    const request = vi.spyOn(service.runtime, 'request').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const pending = call('importVideo', { url: 'https://video.invalid/watch', vocals: false })
    await vi.waitFor(() => expect(request).toHaveBeenCalled())
    call('cancel'); expect(call('taskProgress').stage).toBe('cancelled')
    finish(result()); await expect(pending).rejects.toThrow('已取消')
    expect(store.list().materials).toEqual([]); expect(TrainerNetworkBridge.prototype.close).toHaveBeenCalled()
  })
  it('reports proxy connection failures with safe guidance instead of the private task address', async()=>{
    let fail!:(error:Error)=>void
    const request=vi.spyOn(service.runtime,'request').mockImplementation(()=>new Promise((_,reject)=>{fail=reject}))
    const pending=call('importVideo',{url:'https://video.invalid/watch',vocals:false})
    await vi.waitFor(()=>expect(request).toHaveBeenCalled())
    const bridge=(service as unknown as {bridge:TrainerNetworkBridge}).bridge
    bridge.lastFailure='无法通过所选代理连接音频服务器，请检查代理地址、端口及认证信息。'
    fail(new Error('HTTP Error 502: private-task-token'))
    await expect(pending).rejects.toThrow('所选代理')
    expect(call('taskProgress').stage).toBe('failed');expect(JSON.stringify(call('taskProgress'))).not.toContain('private-task-token')
    expect(store.list().materials).toHaveLength(0)
  })
})
