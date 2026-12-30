import { BrowserWindow } from 'electron'
import { ChatGPTAutomation } from './chatgpt-automation'
import { chromeCompatibleUserAgent, isAllowedConnectionUrl } from './connection-navigation'
import { requestWebReview, reviewPage } from './web-review'

const reviewWindows = new Set<BrowserWindow>()

export function closeChatGPTReviewWindows(): void {
  for (const window of [...reviewWindows]) {
    reviewWindows.delete(window)
    if (!window.isDestroyed()) window.destroy()
  }
}

/** Separate contents, shared authenticated partition. Never navigates the practice chat. */
export async function requestChatGPTReview(prompt: string, partition: string): Promise<unknown> {
  const window = new BrowserWindow({
    width: 1000,
    height: 760,
    show: false,
    skipTaskbar: true,
    title: 'inspace 复盘',
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  reviewWindows.add(window)
  const contents = window.webContents
  contents.setUserAgent(chromeCompatibleUserAgent(process.versions.chrome))
  contents.setAudioMuted(true)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event, url) => { if (!isAllowedConnectionUrl(url)) event.preventDefault() })
  try {
    await contents.loadURL('https://chatgpt.com/')
    if (window.isDestroyed() || contents.isDestroyed()) throw new Error('复盘窗口已关闭。')
    const automation = new ChatGPTAutomation(contents)
    const blocker = await automation.pageBlocker()
    if (blocker) throw new Error(`复盘未完成。对话已保存，可在学习页重试。\n${blocker}`)
    const fresh = await automation.startNewChat()
    if (!fresh.ok) throw new Error(`复盘未完成。对话已保存，可在学习页重试。\n${fresh.message}`)
    return await requestWebReview(reviewPage(contents), prompt)
  } finally {
    reviewWindows.delete(window)
    if (!window.isDestroyed()) window.destroy()
  }
}
