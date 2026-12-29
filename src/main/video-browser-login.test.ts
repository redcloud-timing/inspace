import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { VideoBrowserLogin, videoCookieText, type VideoLoginBrowser } from './video-browser-login'
import { videoLoginSite } from '../shared/video-login'
import type { ChromeCookie } from './chatgpt-browser-login'

const cookie: ChromeCookie = { name: 'SID', value: 'fixture-secret', domain: '.youtube.com', path: '/', expires: 0, secure: true, httpOnly: true }
const codec = { encrypt: (text: string) => Buffer.from(Buffer.from(text).toString('base64')), decrypt: (bytes: Buffer) => Buffer.from(bytes.toString(), 'base64').toString() }
const signedIn = [cookie, { ...cookie, name: 'LOGIN_INFO' }, { ...cookie, name: '__Secure-3PAPISID' }]
const setup = (cookies = signedIn) => {
  const directory = mkdtempSync(join(tmpdir(), 'video-login-test-'))
  const browser = { cookies: vi.fn(async () => cookies), close: vi.fn(async () => {}) }
  const open = vi.fn(async (_directory: string) => browser)
  return { directory, browser, open, login: new VideoBrowserLogin(directory, codec, open) }
}
const url = 'https://www.youtube.com/watch?v=fixture'

describe('site-scoped browser login', () => {
  it('recognizes only the supported video domains and rejects credentials/lookalikes', () => {
    expect(videoLoginSite(url)).toBe('youtube'); expect(videoLoginSite('https://youtu.be/fixture')).toBe('youtube')
    expect(videoLoginSite('https://www.bilibili.com/video/fixture')).toBe('bilibili')
    for (const input of ['https://youtube.com.evil.test', 'file:///youtube.com', 'https://private:token@youtube.com']) expect(videoLoginSite(input)).toBeUndefined()
  })
  it('exports only live unpartitioned cookies of this site with safe Netscape fields', () => {
    const value = videoCookieText('youtube', [cookie, { ...cookie, domain: '.google.com' }, { ...cookie, domain: '.youtube.com.evil.test' }, { ...cookie, name: 'expired', expires: 1 }, { ...cookie, name: 'inject\nrow' }, { ...cookie, name: 'partitioned', partitionKey: {} }])
    expect(value).toContain('#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tfixture-secret')
    expect(value).not.toMatch(/google|evil|expired|inject|partitioned/)
    expect(() => videoCookieText('bilibili', [cookie])).toThrow('还未读到')
  })
  it('keeps secrets encrypted on disk and out of IPC status, and closes only the dedicated browser', async () => {
    const { directory, browser, open, login } = setup()
    await login.begin(url)
    expect(open.mock.calls[0][0]).toBe(join(directory, 'video-browser-login', 'youtube'))
    const state = await login.complete(url)
    expect(state).toEqual({ site: 'youtube', label: 'YouTube', active: false, saved: true })
    expect(JSON.stringify(state)).not.toContain('fixture-secret')
    expect(readFileSync(join(directory, 'video-login.bin'), 'utf8')).not.toContain('fixture-secret')
    expect(new VideoBrowserLogin(directory, codec).cookieText(url)).toContain('fixture-secret')
    expect(login.cookieText('https://www.bilibili.com')).toBeUndefined()
    expect(browser.close).toHaveBeenCalledOnce()
    await login.clear(url); expect(login.cookieText(url)).toBeUndefined()
  })
  it('keeps an empty login open for retry and refuses completing a different site', async () => {
    const { login, browser } = setup([])
    await login.begin(url)
    await expect(login.complete('https://bilibili.com')).rejects.toThrow('网址已改变')
    await expect(login.complete(url)).rejects.toThrow('还未读到')
    expect(login.isActive).toBe(true); expect(browser.close).not.toHaveBeenCalled()
    browser.cookies.mockResolvedValue([cookie])
    await expect(login.complete(url)).rejects.toThrow('完整的 YouTube 登录信息')
    expect(login.isActive).toBe(true)
    browser.cookies.mockResolvedValue(signedIn); await login.complete(url)
  })
  it('updates the encrypted site entry from a file without accepting guest cookies or other sites', async () => {
    const { login } = setup()
    await login.begin(url); await login.complete(url)
    expect(() => login.importFile(url, videoCookieText('youtube', [cookie]))).toThrow('完整')
    expect(login.cookieText(url)).toContain('fixture-secret')
    const file = videoCookieText('youtube', signedIn.map(c => ({ ...c, value: 'updated' }))) + '.evil.test\tTRUE\t/\tTRUE\t0\tSID\tother\n'
    expect(login.importFile('', file)).toBe(true)
    expect(login.cookieText(url)).toContain('updated')
    expect(login.cookieText(url)).not.toMatch(/other|fixture-secret/)
  })
  it('cancels a browser that finishes opening after cancellation and never writes its cookies', async () => {
    const { directory } = setup(); let opened!: (value: VideoLoginBrowser) => void, signal!: AbortSignal
    const browser = { cookies: vi.fn(async () => [cookie]), close: vi.fn(async () => {}) }
    const login = new VideoBrowserLogin(directory, codec, async (_directory, _url, abort) => { signal = abort; return new Promise(resolve => { opened = resolve }) })
    const starting = login.begin(url), cancelled = expect(starting).rejects.toThrow('已取消')
    await login.cancel(); expect(signal.aborted).toBe(true); opened(browser); await cancelled
    expect(browser.close).toHaveBeenCalledOnce(); expect(browser.cookies).not.toHaveBeenCalled()
    expect(existsSync(join(directory, 'video-login.bin'))).toBe(false)
  })
  it('never falls back to plaintext storage when OS encryption fails', async () => {
    const { directory, open } = setup()
    const login = new VideoBrowserLogin(directory, { ...codec, encrypt: () => { throw new Error('系统加密存储不可用') } }, open)
    await login.begin(url); await expect(login.complete(url)).rejects.toThrow('加密存储')
    expect(existsSync(join(directory, 'video-login.bin'))).toBe(false); await login.cancel()
  })
  it('allows explicitly clearing unreadable saved login data', async () => {
    const { login, directory } = setup(); writeFileSync(join(directory, 'video-login.bin'), 'broken')
    expect(() => login.state(url)).toThrow('无法读取'); await login.clear(url)
    expect(login.state(url)?.saved).toBe(false)
  })
})
