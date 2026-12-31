import { createServer, request, type Server } from 'node:http'
import { createServer as tcpServer, connect, type Server as TcpServer, type Socket } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TrainerNetworkBridge, TrainerNetworkSettingsStore, parseProxyRoutes } from './trainer-network'
import { defaultTrainerNetworkSettings, trainerNetworkSettingsSchema } from '../shared/trainer-task'

const servers: Array<Server | TcpServer> = [], bridges: TrainerNetworkBridge[] = [], sockets = new Set<Socket>(), directories: string[] = []
const track = (socket: Socket) => { sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket)); return socket }
async function listen(server: Server | TcpServer) {
  servers.push(server); server.on('connection', track)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing address')
  return address.port
}
function authentication(url: string) { const p = new URL(url); return 'Basic ' + Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64') }
async function fetchThrough(proxy: string, target: string, auth = true) {
  const p = new URL(proxy)
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ hostname: p.hostname, port: p.port, path: target, headers: auth ? { 'proxy-authorization': authentication(proxy) } : {}, agent: false }, response => {
      let body = ''; response.on('data', chunk => { body += chunk }); response.on('end', () => resolve({ status: response.statusCode!, body })); response.on('error', reject)
    }); req.on('error', reject); req.end()
  })
}
async function upstreamProxy(onConnect: (host: string, headers: Record<string, unknown>) => void = () => {}) {
  const server = createServer()
  server.on('connect', (req, client, head) => {
    onConnect(req.url!, req.headers)
    const target = new URL(`http://${req.url}`), upstream = track(connect({ host: '127.0.0.1', port: Number(target.port) }))
    upstream.once('connect', () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) upstream.write(head); client.pipe(upstream); upstream.pipe(client) })
    client.on('close', () => upstream.destroy()); upstream.on('close', () => client.destroy())
  })
  return listen(server)
}
afterEach(async () => {
  await Promise.all(bridges.splice(0).map(bridge => bridge.close()))
  for (const socket of sockets) socket.destroy()
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
describe('trainer task network routes', () => {
  it('parses ordered PAC routes without inventing a direct fallback', () => {
    expect(parseProxyRoutes('PROXY 127.0.0.1:7897; SOCKS5 localhost:1080; DIRECT')).toEqual([{ proxy: 'http://127.0.0.1:7897/' }, { proxy: 'socks5h://localhost:1080' }, {}])
    expect(parseProxyRoutes('HTTPS localhost:8443')).toEqual([{ proxy: 'https://localhost:8443/' }])
    expect(() => parseProxyRoutes('invalid rule')).toThrow('没有提供可用')
    expect(trainerNetworkSettingsSchema.safeParse({ mode: 'proxy', proxyUrl: 'file:///secret', showProgress: true }).success).toBe(false)
    expect(trainerNetworkSettingsSchema.safeParse({ mode: 'proxy', proxyUrl: 'socks5://user:pass@localhost:1080', showProgress: false }).success).toBe(true)
  })
  it('round-trips encrypted settings, preserves a damaged file and allows explicit repair', () => {
    const directory = mkdtempSync(join(tmpdir(), 'trainer-network-settings-')); directories.push(directory)
    const codec = { encrypt: (s: string) => Buffer.from(Buffer.from(s).toString('base64')), decrypt: (b: Buffer) => Buffer.from(b.toString(), 'base64').toString() }
    const store = new TrainerNetworkSettingsStore(directory, codec)
    expect(store.get()).toEqual(defaultTrainerNetworkSettings)
    const settings = { mode: 'proxy' as const, proxyUrl: 'http://user:password@localhost:7897', showProgress: false }
    store.save(settings); expect(new TrainerNetworkSettingsStore(directory, codec).get()).toEqual(settings)
    expect(readFileSync(join(directory, 'network-settings.bin'), 'utf8')).not.toContain('password')
    writeFileSync(join(directory, 'network-settings.bin'), 'damaged'); expect(() => store.get()).toThrow('原文件已保留')
    expect(readFileSync(join(directory, 'network-settings.bin'), 'utf8')).toBe('damaged')
    store.save(defaultTrainerNetworkSettings); expect(store.get()).toEqual(defaultTrainerNetworkSettings)
  })
  it('keeps local/system-route traffic local and requires proxy authentication', async () => {
    const port = await listen(createServer((req, res) => { expect(req.headers['proxy-authorization']).toBeUndefined(); res.end('original bytes') }))
    const resolver = vi.fn(async () => 'PROXY localhost:1')
    const bridge = new TrainerNetworkBridge({ ...defaultTrainerNetworkSettings, mode: 'system' }, resolver); bridges.push(bridge)
    const proxy = await bridge.start(), target = `http://127.0.0.1:${port}/audio`
    expect(bridge.receiveSpeed(0)).toBeUndefined()
    expect((await fetchThrough(proxy, target, false)).status).toBe(407)
    expect(await fetchThrough(proxy, target)).toEqual({ status: 200, body: 'original bytes' }); expect(resolver).not.toHaveBeenCalled()
    expect(bridge.receiveSpeed(500)).toBe(2 * Buffer.byteLength('original bytes'))
    expect(bridge.receiveSpeed(3000)).toBe(0)
    expect(bridge.receiveSpeed(6000)).toBeUndefined()
  })
  it('uses actual media host PAC rules and upstream credentials without leaking them to the origin', async () => {
    const originPort = await listen(createServer((req, res) => { expect(req.headers['proxy-authorization']).toBeUndefined(); res.end(req.url) }))
    const seen: string[] = []
    const proxyPort = await upstreamProxy((host, headers) => { seen.push(host); expect(headers['proxy-authorization']).toBe('Basic ' + Buffer.from('user:password').toString('base64')) })
    const settings = { ...defaultTrainerNetworkSettings, mode: 'proxy' as const, proxyUrl: `http://user:password@127.0.0.1:${proxyPort}` }
    const resolver = vi.fn(async () => 'DIRECT'), route = vi.fn()
    const bridge = new TrainerNetworkBridge(settings, resolver, route); bridges.push(bridge)
    const proxy = await bridge.start()
    expect(await fetchThrough(proxy, `http://127.media.invalid:${originPort}/audio?part=2`)).toEqual({ status: 200, body: '/audio?part=2' })
    expect(seen).toEqual([`127.media.invalid:${originPort}`]); expect(resolver).not.toHaveBeenCalled(); expect(route).toHaveBeenCalledWith('proxy')
  })
  it('tries only the ordered PAC routes and handles CONNECT for HTTPS targets', async () => {
    const originPort = await listen(createServer((_, res) => res.end('tunnel audio')))
    const proxyPort = await upstreamProxy()
    const resolver = vi.fn(async () => `PROXY 127.0.0.1:1; PROXY 127.0.0.1:${proxyPort}`)
    const bridge = new TrainerNetworkBridge(defaultTrainerNetworkSettings, resolver); bridges.push(bridge)
    const proxy = new URL(await bridge.start())
    const body = await new Promise<string>((resolve, reject) => {
      const req = request({ hostname: proxy.hostname, port: proxy.port, method: 'CONNECT', path: `cdn.invalid:${originPort}`, headers: { 'proxy-authorization': authentication(proxy.href) }, agent: false })
      req.on('connect', (response, socket) => {
        expect(response.statusCode).toBe(200)
        socket.write('GET /audio HTTP/1.1\r\nHost: cdn.invalid\r\nConnection: close\r\n\r\n')
        let data = ''; socket.on('data', chunk => { data += chunk }); socket.on('end', () => resolve(data)); socket.on('error', reject)
      }); req.on('error', reject); req.end()
    })
    expect(body).toContain('tunnel audio'); expect(resolver).toHaveBeenCalledWith(`https://cdn.invalid:${originPort}/`)
  })
  it('honors explicit proxy failure without silently requesting DIRECT', async () => {
    const resolver = vi.fn(async () => 'DIRECT')
    const bridge = new TrainerNetworkBridge({ ...defaultTrainerNetworkSettings, mode: 'proxy', proxyUrl: 'http://127.0.0.1:1' }, resolver); bridges.push(bridge)
    const proxy = await bridge.start()
    expect((await fetchThrough(proxy, 'http://media.invalid/audio')).status).toBe(502); expect(resolver).not.toHaveBeenCalled()
    expect(bridge.lastFailure).toContain('所选代理')
  })
  it('flushes buffered tunnel data before a clean upstream EOF closes the client', async () => {
    const bytes=Buffer.alloc(4*1024*1024,97)
    const port=await listen(createServer((_,res)=>{res.setHeader('content-length',bytes.length);res.end(bytes)}))
    const bridge=new TrainerNetworkBridge({...defaultTrainerNetworkSettings,mode:'system'},async()=> 'DIRECT');bridges.push(bridge)
    const proxy=new URL(await bridge.start())
    expect(bridge.receiveSpeed(0)).toBeUndefined()
    const received=await new Promise<Buffer>((resolve,reject)=>{
      const req=request({hostname:proxy.hostname,port:proxy.port,method:'CONNECT',path:`127.0.0.1:${port}`,headers:{'proxy-authorization':authentication(proxy.href)},agent:false})
      req.on('connect',(_,socket)=>{
        socket.write('GET /audio HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');socket.pause()
        const chunks:Buffer[]=[];socket.on('data',chunk=>chunks.push(chunk));socket.on('end',()=>resolve(Buffer.concat(chunks)));socket.on('error',reject)
        setTimeout(()=>socket.resume(),60)
      });req.on('error',reject);req.end()
    })
    const start=received.indexOf('\r\n\r\n')+4
    expect(bridge.receiveSpeed(1000)).toBe(received.length)
    expect(received.length-start).toBe(bytes.length)
    expect(createHash('sha256').update(received.subarray(start)).digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'))
  })
  it('supports authenticated SOCKS5 with remote target names', async () => {
    const originPort = await listen(createServer((_, res) => res.end('socks audio')))
    const seen: string[] = []
    const port = await listen(tcpServer(socket => {
      let stage = 0, buffer = Buffer.alloc(0)
      const receive = (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk])
        if (stage === 0 && buffer.length >= 2 + buffer[1]) { buffer = buffer.subarray(2+buffer[1]); stage = 1; socket.write(Buffer.from([5, 2])) }
        if (stage === 1 && buffer.length >= 2 + buffer[1] + 1) {
          const userLength = buffer[1], passwordLength = buffer[2+userLength]
          if (buffer.length < 3+userLength+passwordLength) return
          seen.push(buffer.subarray(2, 2+userLength).toString(), buffer.subarray(3+userLength, 3+userLength+passwordLength).toString())
          buffer = buffer.subarray(3+userLength+passwordLength); stage = 2; socket.write(Buffer.from([1, 0]))
        }
        if (stage === 2 && buffer.length >= 5 && buffer.length >= 7+buffer[4]) {
          const length = buffer[4]; seen.push(buffer.subarray(5, 5+length).toString())
          const targetPort = buffer.readUInt16BE(5+length), remaining = buffer.subarray(7+length); stage = 3; socket.off('data', receive)
          const upstream = track(connect({ host: '127.0.0.1', port: targetPort }, () => {
            socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0])); if (remaining.length) upstream.write(remaining); socket.pipe(upstream); upstream.pipe(socket)
          })); socket.on('close', () => upstream.destroy()); upstream.on('close', () => socket.destroy())
        }
      }; socket.on('data', receive)
    }))
    const bridge = new TrainerNetworkBridge({ ...defaultTrainerNetworkSettings, mode: 'proxy', proxyUrl: `socks5://user:password@127.0.0.1:${port}` }, async () => 'DIRECT'); bridges.push(bridge)
    expect(await fetchThrough(await bridge.start(), `http://media.invalid:${originPort}/audio`)).toEqual({ status: 200, body: 'socks audio' })
    expect(seen).toEqual(['user', 'password', 'media.invalid'])
  })
  it('closes active download sockets when cancelled', async () => {
    let connected!: () => void; const pending = new Promise<void>(resolve => { connected = resolve })
    const port = await listen(createServer((_, res) => { res.writeHead(200); res.write('partial'); connected() }))
    const bridge = new TrainerNetworkBridge({ ...defaultTrainerNetworkSettings, mode: 'system' }, async () => 'DIRECT'); bridges.push(bridge)
    const requestResult = fetchThrough(await bridge.start(), `http://127.0.0.1:${port}/audio`).catch(() => ({ status: 0, body: '' }))
    await pending; await bridge.close(); expect((await requestResult).status).toBe(0)
  })
})
