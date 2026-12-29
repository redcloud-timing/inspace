// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VideoLoginPanel } from './VideoLoginPanel'
import type { TrainerApi } from '../shared/trainer'
import type { VideoLoginState } from '../shared/video-login'

let container: HTMLDivElement, root: ReturnType<typeof createRoot>, api: TrainerApi
const initial: VideoLoginState = { site: 'youtube', label: 'YouTube', active: false, saved: false }
const imported = vi.fn(), busy = vi.fn()
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  api = { videoLoginState: vi.fn(async () => initial), beginVideoLogin: vi.fn(async () => ({ ...initial, active: true })), completeVideoLogin: vi.fn(async () => ({ ...initial, saved: true })), cancelVideoLogin: vi.fn(async () => {}), clearVideoLogin: vi.fn(async () => initial) } as unknown as TrainerApi
  imported.mockClear(); busy.mockClear()
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
const render = (url = 'https://www.youtube.com/watch?v=fixture') => act(async () => { root.render(<VideoLoginPanel api={api} url={url} disabled={false} retry onImported={imported} onBusy={busy}/>); await Promise.resolve() })
const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent === text)!
describe('video login controls', () => {
  it('completes the login and requests exactly one retry, with a clear action afterward', async () => {
    await render(); await act(async () => button('登录视频网站').click())
    expect(container.textContent).toContain('确认视频可以播放')
    await act(async () => button('完成登录并重试').click())
    expect(imported).toHaveBeenCalledOnce(); expect(container.textContent).toContain('已保存本站登录信息')
    await act(async () => button('清除快捷登录').click())
    expect(api.clearVideoLogin).toHaveBeenCalled(); expect(container.textContent).toContain('无需导出')
  })
  it('retains the login for retry when no cookies can be imported and cancels on leaving', async () => {
    vi.mocked(api.videoLoginState).mockResolvedValueOnce(initial).mockResolvedValueOnce({ ...initial, active: true })
    vi.mocked(api.completeVideoLogin).mockRejectedValue(new Error('请先完成登录。'))
    await render(); await act(async () => button('登录视频网站').click()); await act(async () => button('完成登录并重试').click())
    expect(container.textContent).toContain('请先完成登录'); expect(imported).not.toHaveBeenCalled()
    await act(async () => button('取消登录').click()); expect(api.cancelVideoLogin).toHaveBeenCalled()
    await render('https://bilibili.com'); expect(api.cancelVideoLogin).toHaveBeenCalledTimes(3)
  })
})
