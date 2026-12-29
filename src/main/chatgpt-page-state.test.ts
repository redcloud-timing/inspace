// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatGPTPageState } from './chatgpt-page-state'

describe('provider account-switch errors', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 40 } as DOMRect)
  })
  afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })
  it('recognizes the inline Chinese retry error without requiring role=alert', () => {
    document.body.innerHTML = '<article data-testid="conversation-turn-2" data-turn="assistant"><div><p>你的账户已切换。请重新发送消息</p><button>重试</button></div></article>'
    expect(chatGPTPageState(document)?.message).toContain('账户已切换')
  })
  it('recognizes an English account change notice', () => {
    document.body.innerHTML = '<div role="alert">Your account has changed. Please resend your message.</div>'
    expect(chatGPTPageState(document)?.message).toContain('账户已切换')
  })
  it.each([
    '<div data-markdown-text-style="assistant-message"><p>你的账户已切换。请重新发送消息</p><button>重试</button></div>',
    '<div data-message-author-role="user"><p>你的账户已切换。请重新发送消息</p><button>重试</button></div>',
    '<aside><div>你的账户已切换<button>重试</button></div></aside>',
    '<div style="display:none" role="alert">你的账户已切换</div>',
    '<main><p>你的账户已切换</p><section><button>重试</button></section></main>'
  ])('does not treat quoted, hidden or unrelated text as a page error', (html) => {
    document.body.innerHTML = html
    expect(chatGPTPageState(document)).toBeUndefined()
  })
})
