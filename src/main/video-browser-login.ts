import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { closeLoginBrowser, clearSavedChatGptBrowserLogin, DevToolsClient, findBrowserExecutable, findOpenPort, waitForDevTools, type ChromeCookie } from './chatgpt-browser-login'
import { videoLoginSite, videoSiteLabels, type VideoLoginSite, type VideoLoginState } from '../shared/video-login'

type Codec = { encrypt: (value: string) => Buffer; decrypt: (value: Buffer) => string }
export type VideoLoginBrowser = { cookies: () => Promise<ChromeCookie[]>; close: () => Promise<void> }
type BrowserFactory = (directory: string, url: string, signal: AbortSignal) => Promise<VideoLoginBrowser>
const storedLogins = z.object({ youtube: z.string().max(2_000_000).optional(), bilibili: z.string().max(2_000_000).optional() }).strict()

// Match the presence checks of the bundled YouTube extractor. Only the
// website can ultimately confirm whether the session is still valid.
function youtubeSession(text: string): boolean {
  const names = new Set(text.split(/\r?\n/).flatMap(row => {
    const [domain, , path, , expires, name, value] = row.replace(/^#HttpOnly_/, '').split('\t')
    if (!['.youtube.com', 'www.youtube.com'].includes(domain) || path !== '/' || !value ||
        (Number(expires) !== 0 && !(Number(expires) > Date.now()/1000))) return []
    return [name]
  }))
  return names.has('LOGIN_INFO') && ['SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID'].some(name => names.has(name))
}

export function videoCookieText(site: VideoLoginSite, cookies: ChromeCookie[], now = Date.now() / 1000): string {
  const root = site === 'youtube' ? 'youtube.com' : 'bilibili.com'
  const rows = new Map<string, string>()
  for (const cookie of cookies) {
    const host = cookie.domain.replace(/^\./, '').toLowerCase()
    if (host !== root && !host.endsWith(`.${root}`)) continue
    if (cookie.partitionKey || (cookie.expires > 0 && cookie.expires <= now)) continue
    if (!cookie.name || !cookie.path.startsWith('/') || [cookie.name, cookie.value, cookie.domain, cookie.path].some(value => /[\t\r\n\0]/.test(value))) continue
    const domain = `${cookie.httpOnly ? '#HttpOnly_' : ''}${cookie.domain}`
    rows.set(`${cookie.domain}\0${cookie.path}\0${cookie.name}`, [domain, cookie.domain.startsWith('.') ? 'TRUE' : 'FALSE', cookie.path, cookie.secure ? 'TRUE' : 'FALSE', cookie.expires > 0 ? Math.floor(cookie.expires) : 0, cookie.name, cookie.value].join('\t'))
  }
  if (!rows.size) throw new Error('还未读到该视频网站的 Cookie，请先在登录窗口打开视频并完成登录，再点完成。')
  const value = '# Netscape HTTP Cookie File\n' + [...rows.values()].join('\n') + '\n'
  if (Buffer.byteLength(value) > 2_000_000) throw new Error('网站登录信息过大，请重新登录后重试。')
  return value
}

async function openBrowser(directory: string, url: string, signal: AbortSignal): Promise<VideoLoginBrowser> {
  mkdirSync(directory, { recursive: true })
  const port = await findOpenPort()
  if (signal.aborted) throw new Error('视频登录已取消。')
  const child = spawn(findBrowserExecutable(), [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${directory}`, '--no-first-run', '--no-default-browser-check', '--new-window', url], { stdio: 'ignore', windowsHide: false })
  let client: DevToolsClient | undefined
  const abort = () => { client?.close(); child.kill() }
  signal.addEventListener('abort', abort, { once: true })
  child.on('error', () => { /* waitForDevTools supplies a safe user-facing error. */ })
  try {
    const version = await waitForDevTools(port)
    client = await DevToolsClient.connect(version.webSocketDebuggerUrl)
    if (signal.aborted) throw new Error('视频登录已取消。')
    const connected = client
    return {
      cookies: async () => (await connected.command<{ cookies: ChromeCookie[] }>('Storage.getCookies')).cookies,
      close: async () => { signal.removeEventListener('abort', abort); await closeLoginBrowser(connected, child) }
    }
  } catch {
    signal.removeEventListener('abort', abort)
    await closeLoginBrowser(client, child)
    throw new Error('无法打开视频登录浏览器，请确认已安装 Chrome 或 Edge 后重试。')
  }
}

export class VideoBrowserLogin {
  private readonly file: string
  private active?: { site: VideoLoginSite; abort: AbortController; browser?: VideoLoginBrowser; timer?: ReturnType<typeof setTimeout> }
  constructor(private directory: string, private codec: Codec, private browserFactory: BrowserFactory = openBrowser) {
    this.file = join(directory, 'video-login.bin')
  }
  get isActive(): boolean { return Boolean(this.active) }
  private read(): z.infer<typeof storedLogins> {
    if (!existsSync(this.file)) return {}
    try { return storedLogins.parse(JSON.parse(this.codec.decrypt(readFileSync(this.file)))) } catch { throw new Error('保存的视频登录信息无法读取，请清除快捷登录后重新登录。') }
  }
  private write(value: z.infer<typeof storedLogins>): void {
    const encrypted = this.codec.encrypt(JSON.stringify(value))
    writeFileSync(this.file + '.tmp', encrypted, { mode: 0o600 }); renameSync(this.file + '.tmp', this.file)
  }
  importFile(url: string, value: string): boolean {
    // File imports made before a URL is pasted must also supersede old logins.
    const youtubeOnly = !url && /^(?:#HttpOnly_)?(?:\.|www\.)?youtube\.com\t/im.test(value)
    const site = youtubeOnly ? 'youtube' : videoLoginSite(url)
    if (!site) return false
    const rows = value.split(/\r?\n/).flatMap(line => {
      const fields = line.replace(/^#HttpOnly_/, '').split('\t')
      if (fields.length !== 7 || !['TRUE', 'FALSE'].includes(fields[3]) || !/^\d+$/.test(fields[4])) return []
      const [domain, , path, secure, expires, name, content] = fields
      return [{ domain, path, secure: secure === 'TRUE', expires: Number(expires), name, value: content, httpOnly: line.startsWith('#HttpOnly_') }]
    })
    this.save(site, videoCookieText(site, rows))
    return true
  }
  private save(site: VideoLoginSite, text: string) {
    if (site === 'youtube' && !youtubeSession(text)) {
      throw new Error('未检测到完整的 YouTube 登录信息。请在登录窗口登录账号并播放视频，或导入更新的 Cookie 文件。')
    }
    const stored = this.read(); stored[site] = text; this.write(stored)
  }
  state(url: string): VideoLoginState | undefined {
    const site = videoLoginSite(url)
    return site ? { site, label: videoSiteLabels[site], saved: Boolean(this.cookieText(url)), active: this.active?.site === site } : undefined
  }
  cookieText(url: string): string | undefined {
    const site = videoLoginSite(url)
    const value = site && this.read()[site]
    return site === 'youtube' && value && !youtubeSession(value) ? undefined : value
  }
  async begin(url: string): Promise<VideoLoginState> {
    const site = videoLoginSite(url)
    if (!site) throw new Error('快捷登录目前支持 YouTube 和哔哩哔哩，其他网站可导入 cookies.txt。')
    if (this.active) throw new Error('请先完成或取消当前网站登录。')
    this.read() // Surface unreadable storage before opening an orphan browser.
    const active: NonNullable<VideoBrowserLogin['active']> = { site, abort: new AbortController() }; this.active = active
    try {
      // A dedicated browser profile never reads or closes the user's everyday browser.
      active.browser = await this.browserFactory(join(this.directory, 'video-browser-login', site), url, active.abort.signal)
      if (this.active !== active) { await active.browser.close(); throw new Error('视频登录已取消。') }
      active.timer = setTimeout(() => { void this.cancel() }, 10 * 60_000)
      return this.state(url)!
    } catch (error) { if (this.active === active) this.active = undefined; throw error }
  }
  async complete(url: string): Promise<VideoLoginState> {
    const active = this.active
    if (!active?.browser || active.site !== videoLoginSite(url)) throw new Error('登录窗口已关闭或视频网址已改变，请重新打开登录。')
    let cookies: ChromeCookie[]
    try { cookies = await active.browser.cookies() } catch { await this.cancel(); throw new Error('登录浏览器已关闭，请重新打开后导入。') }
    if (this.active !== active) throw new Error('视频登录已取消。')
    this.save(active.site, videoCookieText(active.site, cookies))
    await this.cancel()
    return this.state(url)!
  }
  async cancel(): Promise<void> {
    const active = this.active; this.active = undefined
    if (active) { clearTimeout(active.timer); if (!active.browser) active.abort.abort(); await active.browser?.close().catch(() => undefined) }
  }
  async clear(url: string): Promise<VideoLoginState | undefined> {
    const site = videoLoginSite(url)
    if (!site) return
    await this.cancel()
    let stored: z.infer<typeof storedLogins>
    try { stored = this.read() } catch { stored = {} }
    delete stored[site]; this.write(stored)
    const root = resolve(this.directory, 'video-browser-login'), profile = resolve(root, site)
    if (!profile.startsWith(root + sep)) throw new Error('无效的视频登录目录。')
    await clearSavedChatGptBrowserLogin(profile)
    return this.state(url)
  }
}
