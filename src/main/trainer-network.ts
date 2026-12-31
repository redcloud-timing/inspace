import { createServer, request as httpRequest, Agent, type IncomingMessage, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http'
import { connect as tcpConnect, isIP, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { defaultTrainerNetworkSettings, trainerNetworkSettingsSchema, type TrainerNetworkSettings } from '../shared/trainer-task'

export type NetworkRoute = { proxy?: string }
const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '')
function localHost(host: string): boolean { return host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.')) }

/** Chromium evaluates system/PAC rules for the actual target, including CDN hosts. */
export function parseProxyRoutes(result: string): NetworkRoute[] {
  const routes: NetworkRoute[] = []
  for (const entry of result.split(';').slice(0, 8)) {
    const value = entry.trim()
    if (value === 'DIRECT') { routes.push({}); continue }
    const match = /^(PROXY|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+([^\s/]+)$/i.exec(value)
    if (!match) continue
    const scheme = ({ PROXY: 'http', HTTPS: 'https', SOCKS: 'socks4a', SOCKS4: 'socks4a', SOCKS5: 'socks5h' } as Record<string, string>)[match[1].toUpperCase()]
    try { const proxy = new URL(`${scheme}://${match[2]}`); if (proxy.hostname && proxy.port) routes.push({ proxy: proxy.href }) } catch { /* Unknown PAC routes cannot silently become direct. */ }
  }
  if (!routes.length) throw new Error('系统没有提供可用的网络路线，请检查自动代理设置或选择指定代理。')
  return routes
}

export class TrainerNetworkSettingsStore {
  private file: string
  constructor(directory: string, private codec: { encrypt: (s: string) => Buffer; decrypt: (b: Buffer) => string }) { this.file = join(directory, 'network-settings.bin') }
  get(): TrainerNetworkSettings {
    if (!existsSync(this.file)) return { ...defaultTrainerNetworkSettings }
    try { return trainerNetworkSettingsSchema.parse(JSON.parse(this.codec.decrypt(readFileSync(this.file)))) } catch { throw new Error('视频网络设置无法读取，原文件已保留；请重新保存网络设置。') }
  }
  save(input: unknown): TrainerNetworkSettings {
    const value = trainerNetworkSettingsSchema.parse(input)
    writeFileSync(this.file + '.tmp', this.codec.encrypt(JSON.stringify(value))); renameSync(this.file + '.tmp', this.file)
    return value
  }
}

function readSocket(socket: Socket, size?: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0)
    const done = (error?: Error, count?: number) => {
      socket.pause(); socket.off('data', onData); socket.off('error', onError); socket.off('close', onClose); clearTimeout(timer)
      if (error) reject(error)
      else { const end = count!; if (data.length > end) socket.unshift(data.subarray(end)); resolve(data.subarray(0, end)) }
    }
    const onData = (chunk: Buffer) => {
      data = Buffer.concat([data, chunk])
      const end = size ?? (data.indexOf('\r\n\r\n') < 0 ? 0 : data.indexOf('\r\n\r\n') + 4)
      if (end && data.length >= end) done(undefined, end)
      else if (data.length > 65536) done(new Error('代理响应过大。'))
    }
    const onError = () => done(new Error('代理连接失败。'))
    const onClose = () => done(new Error('代理连接已关闭。'))
    const timer = setTimeout(() => { done(new Error('代理响应超时。')); socket.destroy() }, 15000)
    socket.on('data', onData); socket.once('error', onError); socket.once('close', onClose); socket.resume()
  })
}

/** Task-scoped, authenticated loopback proxy. All external sockets belong to main,
 * so Python/FFmpeg share the same system/PAC/manual route and OS TUN routing. */
export class TrainerNetworkBridge {
  lastFailure?: string
  private server?: Server
  private receivedBytes = 0
  private samples: { time: number; bytes: number }[] = []
  private countReceived = (chunk: Buffer) => { this.receivedBytes += chunk.length }
  // Count only inbound traffic once, across all connections in this task.
  // CONNECT carries encrypted data, so this includes TLS overhead.
  receiveSpeed(now = performance.now()): number | undefined {
    this.samples = this.samples.filter(sample => now - sample.time <= 2500)
    const first = this.samples[0]
    if (!first || now - this.samples[this.samples.length - 1].time >= 250)
      this.samples.push({ time: now, bytes: this.receivedBytes })
    if (!first || now - first.time < 250) return undefined
    return (this.receivedBytes - first.bytes) * 1000 / (now - first.time)
  }
  private sockets = new Set<Socket>()
  private closed = false
  private secret = randomBytes(32).toString('hex')
  private authorization = Buffer.from('Basic ' + Buffer.from(`speakhub:${this.secret}`).toString('base64'))
  constructor(private settings: TrainerNetworkSettings, private resolveProxy: (url: string) => Promise<string>, private onRoute: (route: 'direct' | 'proxy') => void = () => {}) {}
  async start(): Promise<string> {
    const server = createServer((req, res) => { void this.forward(req, res) })
    this.server = server
    server.on('connection', socket => this.track(socket))
    server.on('clientError', (_, socket) => socket.destroy())
    server.on('connect', (req, client, head) => { void this.tunnel(req, client, head) })
    server.headersTimeout = 15000
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
    const address = server.address()
    if (!address || typeof address === 'string' || this.closed) { await this.close(); throw new Error('下载网络通道未就绪。') }
    return `http://speakhub:${this.secret}@127.0.0.1:${address.port}`
  }
  private track(socket: Socket): Socket {
    this.sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => this.sockets.delete(socket))
    if (this.closed) socket.destroy()
    return socket
  }
  private authorized(req: IncomingMessage): boolean {
    const value = req.headers['proxy-authorization']
    const supplied = Buffer.from(typeof value === 'string' ? value : '')
    return supplied.length === this.authorization.length && timingSafeEqual(supplied, this.authorization)
  }
  private async routes(url: URL): Promise<NetworkRoute[]> {
    if (localHost(hostOf(url)) || this.settings.mode === 'system') return [{}]
    if (this.settings.mode === 'proxy') return [{ proxy: this.settings.proxyUrl }]
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([this.resolveProxy(url.href), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('系统代理解析超时。')), 12000) })])
      return parseProxyRoutes(result)
    } finally { clearTimeout(timer) }
  }
  private async rawConnect(host: string, port: number, secure = false): Promise<Socket> {
    if (this.closed) throw new Error('下载已取消。')
    const socket = this.track(secure ? tlsConnect({ host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: true }) : tcpConnect({ host, port }))
    await new Promise<void>((resolve, reject) => {
      const event = secure ? 'secureConnect' : 'connect'
      const timer = setTimeout(() => { cleanup(); socket.destroy(); reject(new Error('网络连接超时。')) }, 15000)
      const cleanup = () => { clearTimeout(timer); socket.off('error', fail); socket.off('close', fail) }
      const fail = () => { cleanup(); socket.destroy(); reject(new Error('网络连接失败。')) }
      socket.once(event, () => { cleanup(); resolve() }); socket.once('error', fail); socket.once('close', fail)
    })
    if (this.closed) { socket.destroy(); throw new Error('下载已取消。') }
    return socket
  }
  private async connectRoute(target: URL, route: NetworkRoute): Promise<Socket> {
    const host = hostOf(target), port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
    if (!route.proxy) return this.rawConnect(host, port)
    const proxy = new URL(route.proxy), proxyHost = hostOf(proxy), protocol = proxy.protocol
    const socket = await this.rawConnect(proxyHost, Number(proxy.port || (protocol === 'https:' ? 443 : protocol === 'http:' ? 80 : 1080)), protocol === 'https:')
    try {
      if (protocol === 'http:' || protocol === 'https:') {
        const authority = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`
        const credentials = proxy.username || proxy.password ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}\r\n` : ''
        socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${credentials}Connection: keep-alive\r\n\r\n`)
        const response = (await readSocket(socket)).toString('latin1')
        if (!/^HTTP\/1\.[01] 200\b/.test(response)) throw new Error('代理拒绝连接，请检查代理地址及登录信息。')
      } else if (protocol === 'socks5:' || protocol === 'socks5h:') {
        const auth = !!(proxy.username || proxy.password)
        socket.write(auth ? Buffer.from([5, 2, 0, 2]) : Buffer.from([5, 1, 0]))
        const greeting = await readSocket(socket, 2)
        if (greeting[0] !== 5 || ![0, 2].includes(greeting[1])) throw new Error('SOCKS 代理不支持当前认证方式。')
        if (greeting[1] === 2) {
          const user = Buffer.from(decodeURIComponent(proxy.username)), password = Buffer.from(decodeURIComponent(proxy.password))
          socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([password.length]), password]))
          if ((await readSocket(socket, 2))[1] !== 0) throw new Error('SOCKS 代理认证失败。')
        }
        const domain = Buffer.from(host), portBuffer = Buffer.alloc(2); portBuffer.writeUInt16BE(port)
        if (domain.length > 255) throw new Error('目标地址过长。')
        socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, domain.length]), domain, portBuffer]))
        const header = await readSocket(socket, 4)
        if (header[0] !== 5 || header[1] !== 0) throw new Error('SOCKS 代理无法连接音频服务器。')
        const length = header[3] === 1 ? 4 : header[3] === 4 ? 16 : header[3] === 3 ? (await readSocket(socket, 1))[0] : -1
        if (length < 0) throw new Error('SOCKS 代理响应无效。')
        await readSocket(socket, length + 2)
      } else if (protocol === 'socks4:' || protocol === 'socks4a:') {
        const portBuffer = Buffer.alloc(2); portBuffer.writeUInt16BE(port)
        socket.write(Buffer.concat([Buffer.from([4, 1]), portBuffer, Buffer.from([0, 0, 0, 1]), Buffer.from(decodeURIComponent(proxy.username)), Buffer.from([0]), Buffer.from(host), Buffer.from([0])]))
        if ((await readSocket(socket, 8))[1] !== 90) throw new Error('SOCKS4 代理连接失败。')
      } else throw new Error('代理协议不受支持。')
      return socket
    } catch (error) { socket.destroy(); throw error }
  }
  private async connectTarget(url: URL): Promise<Socket> {
    let lastError: unknown
    let routes: NetworkRoute[]
    try { routes = await this.routes(url) } catch {
      this.lastFailure = '系统代理规则解析失败或超时，请检查自动代理设置，或选择指定代理。'
      throw new Error(this.lastFailure)
    }
    for (const route of routes) {
      try { const socket = await this.connectRoute(url, route); this.lastFailure = undefined; this.onRoute(route.proxy ? 'proxy' : 'direct'); return socket } catch (error) {
        lastError = error
        this.lastFailure = route.proxy ? '无法通过所选代理连接音频服务器，请检查代理地址、端口及认证信息。' : '系统网络无法连接音频服务器，请检查直连或 TUN 的路由与 DNS 设置。'
        if (this.closed) break
      }
    }
    throw lastError instanceof Error ? lastError : new Error('没有可用的下载网络路线。')
  }
  private async tunnel(req: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    if (!this.authorized(req)) { client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="inspace"\r\nConnection: close\r\n\r\n'); return }
    try {
      const target = new URL(`https://${req.url}`)
      if (!target.hostname || target.username || target.password || target.pathname !== '/' || target.search || target.hash) throw new Error()
      const upstream = await this.connectTarget(target)
      if (client.destroyed) { upstream.destroy(); return }
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) upstream.write(head)
      client.once('close', () => upstream.destroy())
      upstream.once('error', () => client.destroy())
      // A clean upstream EOF must flush the client's queued bytes before closing.
      upstream.once('close', () => { if (!upstream.readableEnded) client.destroy() })
      upstream.setTimeout(60000, () => upstream.destroy()); client.pipe(upstream)
      upstream.on('data', this.countReceived); upstream.pipe(client); upstream.resume()
    } catch { client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n') }
  }
  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorized(req)) { res.writeHead(407, { 'proxy-authenticate': 'Basic realm="inspace"' }); res.end(); return }
    try {
      const target = new URL(req.url || '')
      if (target.protocol !== 'http:' || target.username || target.password) throw new Error()
      const upstream = await this.connectTarget(target)
      if (res.destroyed) { upstream.destroy(); return }
      const headers: IncomingHttpHeaders = { ...req.headers, host: target.host }; delete headers['proxy-authorization']; delete headers['proxy-connection']
      const agent = new Agent({ keepAlive: false }); agent.createConnection = () => upstream
      const outgoing = httpRequest({ hostname: hostOf(target), port: target.port || 80, method: req.method, path: target.pathname + target.search, headers, agent }, response => {
        res.writeHead(response.statusCode || 502, response.headers)
        response.on('data', this.countReceived); response.pipe(res)
      })
      outgoing.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
      outgoing.setTimeout(60000, () => outgoing.destroy()); res.once('close', () => { outgoing.destroy(); agent.destroy() }); req.pipe(outgoing); upstream.resume()
    } catch { if (!res.headersSent) res.writeHead(502); res.end() }
  }
  async close(): Promise<void> {
    this.closed = true
    for (const socket of this.sockets) socket.destroy()
    const server = this.server; this.server = undefined
    if (server) await new Promise<void>(resolve => server.close(() => resolve()))
  }
}
