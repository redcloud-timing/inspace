import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  browser: vi.fn(),
  startNewChat: vi.fn(),
  pageBlocker: vi.fn(),
  requestWebReview: vi.fn(),
  reviewPage: vi.fn((contents: unknown) => ({ contents }))
}))

vi.mock('electron', () => ({ BrowserWindow: mocks.browser }))
vi.mock('./chatgpt-automation', () => ({
  ChatGPTAutomation: vi.fn(function () {
    return { startNewChat: mocks.startNewChat, pageBlocker: mocks.pageBlocker }
  })
}))
vi.mock('./web-review', () => ({
  requestWebReview: mocks.requestWebReview,
  reviewPage: mocks.reviewPage
}))

import { requestChatGPTReview } from './chatgpt-review-window'

describe('background ChatGPT review window', () => {
  let contents: {
    setUserAgent: ReturnType<typeof vi.fn>
    setAudioMuted: ReturnType<typeof vi.fn>
    setWindowOpenHandler: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
    loadURL: ReturnType<typeof vi.fn>
    isDestroyed: ReturnType<typeof vi.fn>
  }
  let window: { webContents: typeof contents; isDestroyed: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    vi.clearAllMocks()
    contents = {
      setUserAgent: vi.fn(),
      setAudioMuted: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      loadURL: vi.fn(async () => undefined),
      isDestroyed: vi.fn(() => false)
    }
    window = { webContents: contents, isDestroyed: vi.fn(() => false), destroy: vi.fn() }
    mocks.browser.mockImplementation(function () { return window })
    mocks.startNewChat.mockResolvedValue({ ok: true })
    mocks.pageBlocker.mockResolvedValue(undefined)
    mocks.requestWebReview.mockResolvedValue({ summary: 'done' })
  })

  it('uses a muted hidden window in the shared login partition and closes it after review', async () => {
    await expect(requestChatGPTReview('prompt', 'persist:speaksub-chatgpt')).resolves.toEqual({ summary: 'done' })
    expect(mocks.browser).toHaveBeenCalledWith(expect.objectContaining({
      show: false,
      skipTaskbar: true,
      webPreferences: expect.objectContaining({
        partition: 'persist:speaksub-chatgpt',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      })
    }))
    expect(contents.loadURL).toHaveBeenCalledWith('https://chatgpt.com/')
    expect(contents.setAudioMuted).toHaveBeenCalledWith(true)
    expect(mocks.startNewChat).toHaveBeenCalledOnce()
    expect(mocks.requestWebReview).toHaveBeenCalledWith({ contents }, 'prompt')
    expect(window.destroy).toHaveBeenCalledOnce()
  })

  it('does not send a prompt when the page is blocked and still closes the window', async () => {
    mocks.pageBlocker.mockResolvedValue('请登录 ChatGPT')
    await expect(requestChatGPTReview('prompt', 'persist:speaksub-chatgpt')).rejects.toThrow('对话已保存，可在学习页重试')
    expect(mocks.startNewChat).not.toHaveBeenCalled()
    expect(mocks.requestWebReview).not.toHaveBeenCalled()
    expect(window.destroy).toHaveBeenCalledOnce()
  })
})
