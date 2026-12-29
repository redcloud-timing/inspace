import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { ChatGPTAutomation } from './chatgpt-automation'
import { readChatGPTMessages } from './chatgpt-page-dom'
import { chatGPTPageState } from './chatgpt-page-state'
import { reviewRequestPrompt } from '../shared/review-prompt'

export interface ReviewPage {
  send(prompt: string): Promise<void>
  snapshot(): Promise<{ messages: ReturnType<typeof readChatGPTMessages>; generating: boolean; blocker?: string }>
}

export function reviewPage(contents: WebContents): ReviewPage {
  return {
    async send(prompt) {
      const automation = new ChatGPTAutomation(contents)
      await automation.stopGenerating()
      const result = await automation.fillAndSendPrompt(prompt)
      if (!result.ok) throw new Error(result.message)
    },
    snapshot: () => contents.executeJavaScript(`(() => ({
      messages: (${readChatGPTMessages.toString()})(document),
      blocker: (${chatGPTPageState.toString()})(document)?.message,
      generating: [...document.querySelectorAll('button[data-testid="stop-button"], button[aria-label="Stop generating" i], button[aria-label="Stop" i], button[aria-label="停止生成"], button[aria-label="停止"]')].some(b => b.getClientRects().length > 0 && getComputedStyle(b).visibility !== 'hidden')
    }))()`)
  }
}

export function parseWebReview(text: string, requestId: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error('复盘还没有返回 JSON。')
  const value = JSON.parse(cleaned.slice(start, end + 1)) as { requestId?: string; review?: unknown }
  if (value.requestId !== requestId || !value.review) throw new Error('复盘回复与当前请求不匹配。')
  return value.review
}

// Only accept an assistant response following this exact request, never an older reply.
export async function requestWebReview(page: ReviewPage, prompt: string, options: { timeoutMs?: number; pollMs?: number; stableMs?: number } = {}): Promise<unknown> {
  const requestId = randomUUID()
  const marker = `SPEAKHUB_REVIEW_${requestId}`
  await page.send(reviewRequestPrompt(prompt, requestId))
  const deadline = Date.now() + (options.timeoutMs ?? 120_000)
  let previous = ''; let stableSince = Date.now(), sawGeneration = false
  while (Date.now() < deadline) {
    const snapshot = await page.snapshot()
    if (snapshot.blocker) throw new Error(`复盘未完成。对话已保存，可在学习页重试。\n${snapshot.blocker}`)
    let requestIndex = -1
    snapshot.messages.forEach((row, index) => { if (row.speaker === 'user' && row.text.includes(marker)) requestIndex = index })
    const replies: string[] = []
    if (requestIndex >= 0) {
      for (const row of snapshot.messages.slice(requestIndex + 1)) {
        if (row.speaker === 'user') break
        if (row.speaker === 'assistant') replies.push(row.text)
      }
      sawGeneration ||= snapshot.generating
    }
    const reply = replies.join('\n')
    if (snapshot.generating || reply !== previous) { previous = reply; stableSince = Date.now() }
    const stableFor = Date.now() - stableSince
    if (reply && !snapshot.generating && stableFor >= (options.stableMs ?? 1500)) {
      // A progress message or another assistant body may precede the JSON.
      for (const candidate of [...replies.reverse(), reply]) {
        try { return parseWebReview(candidate, requestId) } catch { /* Check the next candidate. */ }
      }
      if (sawGeneration && stableFor >= 5000) throw new Error('ChatGPT 已停止生成，但回复格式无法读取。对话已保存，可在学习页重试。')
    }
    await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 400))
  }
  throw new Error(previous
    ? 'ChatGPT 未及时完成可读取的复盘。对话已保存，可在学习页重试。'
    : '等待 ChatGPT 复盘回复超时。对话已保存，可在学习页重试。')
}
