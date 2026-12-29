import { describe, expect, it, vi } from 'vitest'
import { parseWebReview, requestWebReview, type ReviewPage } from './web-review'

describe('web review reply boundary', () => {
  it('rejects a reply from another request and accepts fenced JSON', () => {
    expect(() => parseWebReview('{"requestId":"old","review":{}}', 'new')).toThrow()
    expect(parseWebReview('```json\n{"requestId":"new","review":{"summary":"ok"}}\n```', 'new')).toEqual({ summary: 'ok' })
    expect(parseWebReview('json\n{"requestId":"new","review":{"summary":"ok"}}', 'new')).toEqual({ summary: 'ok' })
  })
  it('waits for its own complete assistant reply, ignoring older messages and streaming fragments', async () => {
    let prompt = ''; let requestId = ''; let calls = 0
    const page: ReviewPage = {
      send: vi.fn(async value => { prompt = value; requestId = value.match(/SPEAKHUB_REVIEW_([a-f0-9-]+)/)![1] }),
      snapshot: async () => {
        calls++
        const messages = [{ sourceMessageId: 'old', speaker: 'assistant', text: '{"summary":"stale"}' }]
        if (calls > 1) messages.push({ sourceMessageId: 'request', speaker: 'user', text: prompt })
        if (calls > 2) messages.push(
          { sourceMessageId: 'progress', speaker: 'assistant', text: 'Preparing the review…' },
          { sourceMessageId: 'answer', speaker: 'assistant', text: JSON.stringify({ requestId, review: { summary: 'fresh' } }) }
        )
        return { messages, generating: calls < 4 }
      }
    }
    await expect(requestWebReview(page, 'Review my conversation', { timeoutMs: 200, pollMs: 1, stableMs: 0 })).resolves.toEqual({ summary: 'fresh' })
    expect(calls).toBeGreaterThanOrEqual(4)
  })
  it('fails visibly when the page never supplies a valid reply', async () => {
    await expect(requestWebReview({ send: async () => undefined, snapshot: async () => ({ messages: [], generating: false }) }, 'review', { timeoutMs: 5, pollMs: 1, stableMs: 0 })).rejects.toThrow('对话已保存')
  })
  it('surfaces a provider error on the first poll', async () => {
    const snapshot = vi.fn(async () => ({ messages: [], generating: false, blocker: 'ChatGPT 提示账户已切换' }))
    await expect(requestWebReview({ send: async () => undefined, snapshot }, 'Review')).rejects.toThrow('账户已切换')
    expect(snapshot).toHaveBeenCalledOnce()
  })
  it('reports a malformed completed reply without waiting for the full timeout', async () => {
    vi.useFakeTimers()
    try {
      let prompt = ''
      const snapshot = vi.fn(async () => ({
        messages: [
          { sourceMessageId: 'request', speaker: 'user', text: prompt },
          { sourceMessageId: 'reply', speaker: 'assistant', text: 'The review is in plain text.' }
        ],
        generating: false
      })).mockResolvedValueOnce({ messages: [], generating: true })
      const page: ReviewPage = {
        send: async value => { prompt = value },
        snapshot: async () => {
          const state = await snapshot()
          if (state.generating) state.messages.push({ sourceMessageId: 'request', speaker: 'user', text: prompt })
          return state
        }
      }
      const result = expect(requestWebReview(page, 'Review')).rejects.toThrow('回复格式无法读取')
      await vi.advanceTimersByTimeAsync(6000)
      await result
    } finally { vi.useRealTimers() }
  })
})
