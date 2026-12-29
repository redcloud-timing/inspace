// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { ChatGPTAdapter, parseChatGPTPage } from './chatgpt-adapter'

describe('ChatGPT DOM fixture', () => {
  it('reads standalone message bodies in order, retains streaming identity and avoids nested duplicates', () => {
    document.body.innerHTML = '<div data-user-message-bubble>Question</div><div data-markdown-text-style="assistant-message"><p>Answer</p></div>'
    const before = parseChatGPTPage(document)
    expect(before.map(row => [row.speaker, row.text])).toEqual([['user', 'Question'], ['assistant', 'Answer']])
    document.querySelector('p')!.textContent = 'Answer completed'
    expect(parseChatGPTPage(document)[1]).toMatchObject({ sourceMessageId: before[1].sourceMessageId, text: 'Answer completed' })
    document.body.insertAdjacentHTML('beforeend', '<div data-message-author-role="assistant" data-message-id="a"><div data-markdown-text-style="assistant-message">Attributed</div></div><nav><div data-user-message-bubble>Sidebar</div></nav>')
    expect(parseChatGPTPage(document).map(row => row.text)).toEqual(['Question', 'Answer completed', 'Attributed'])
  })
  it('reads explicit turn roles without inner author attributes and avoids duplicate nested messages', () => {
    document.body.innerHTML = '<article data-testid="conversation-turn-1" data-turn="user"><div data-user-message-bubble>Material</div></article><article data-testid="conversation-turn-2" data-turn="assistant"><div data-markdown-text-style="assistant-message">Ready to talk.</div></article>'
    expect(parseChatGPTPage(document).map(({ speaker, text }) => [speaker, text])).toEqual([['user', 'Material'], ['assistant', 'Ready to talk.']])
    const before = parseChatGPTPage(document)[1].sourceMessageId
    document.querySelector('[data-turn="assistant"]')!.innerHTML = '<div data-message-author-role="assistant"><div data-markdown-text-style="assistant-message">Still ready.</div></div>'
    const rows = parseChatGPTPage(document)
    expect(rows).toHaveLength(2); expect(rows[1].text).toBe('Still ready.'); expect(rows[1].sourceMessageId).toBe(before)
  })

  it('retains a final answer beside an empty nested attribution marker', () => {
    document.body.innerHTML = '<div data-message-author-role="assistant" data-message-id="a"><div data-message-author-role="assistant"></div><div data-markdown-text-style="assistant-message">The complete answer.</div></div>'
    expect(parseChatGPTPage(document)).toEqual([{ sourceMessageId: 'a', speaker: 'assistant', text: 'The complete answer.', status: 'complete' }])
  })
  it('keeps unidentified DOM nodes stable when siblings disappear', () => {
    document.body.innerHTML = '<div data-message-author-role="user">One</div><div data-message-author-role="assistant">Two</div>'
    const before = parseChatGPTPage(document)
    document.body.firstElementChild!.remove()
    expect(parseChatGPTPage(document)[0].sourceMessageId).toBe(before[1].sourceMessageId)
    document.body.insertAdjacentHTML('beforeend', '<div data-message-author-role="user">Three</div>')
    expect(parseChatGPTPage(document)[1].sourceMessageId).not.toBe(before[0].sourceMessageId)
  })

  it('coalesces streaming mutations without dropping the final text or later turns', async () => {
    vi.useFakeTimers()
    document.body.innerHTML = ''
    const onEvent = vi.fn()
    const adapter = new ChatGPTAdapter({ executeJavaScript: async (script: string) => window.eval(script), isDestroyed: () => false } as never, onEvent, vi.fn())
    try {
      adapter.start()
      await vi.advanceTimersByTimeAsync(0)
      document.body.innerHTML = '<div data-message-author-role="assistant" data-message-id="a1">Hello</div>'
      await Promise.resolve()
      for (let i = 0; i < 40; i++) { document.body.firstElementChild!.textContent = `Hello ${i}`; await Promise.resolve() }
      document.body.insertAdjacentHTML('beforeend', '<div data-message-author-role="user" data-message-id="u1">Next turn</div>')
      await vi.advanceTimersByTimeAsync(350)
      expect(onEvent.mock.calls.map(([event]) => event.text)).toEqual(['Hello 39', 'Next turn'])
    } finally { adapter.stop(); vi.useRealTimers() }
  })

  it('bounds shutdown flushing even when the page stops responding', async () => {
    vi.useFakeTimers()
    const adapter = new ChatGPTAdapter({ executeJavaScript: () => new Promise(() => {}), isDestroyed: () => false } as never, vi.fn(), vi.fn())
    try {
      adapter.start()
      const done = vi.fn()
      void adapter.flush().then(done)
      await vi.advanceTimersByTimeAsync(6500)
      expect(done).toHaveBeenCalledOnce()
    } finally { adapter.stop(); vi.useRealTimers() }
  })

  it('reads every message inside a shared search container', () => {
    document.body.innerHTML = `<section data-content-search-unit-key="conversation">
      <article data-testid="conversation-turn-40"><div data-message-author-role="user" data-message-id="u40">Question forty.</div></article>
      <article data-testid="conversation-turn-41"><div data-message-author-role="assistant" data-message-id="a41">Answer forty-one.</div></article>
    </section>`
    expect(parseChatGPTPage(document).map(row => row.text)).toEqual(['Question forty.', 'Answer forty-one.'])
  })

  it('keeps stable turn identities after earlier messages leave the DOM', () => {
    document.body.innerHTML = '<article data-testid="conversation-turn-40"><div data-message-author-role="user">First question</div></article><article data-testid="conversation-turn-41"><div data-message-author-role="assistant">First answer</div></article>'
    const before = parseChatGPTPage(document)
    document.querySelector('article')!.remove()
    document.body.insertAdjacentHTML('beforeend', '<article data-testid="conversation-turn-42"><div data-message-author-role="user">Next question</div></article>')
    const after = parseChatGPTPage(document)
    expect(after[0].sourceMessageId).toBe(before[1].sourceMessageId)
    expect(after[1].sourceMessageId).not.toBe(before[0].sourceMessageId)
  })

  it('recovers from a never-resolving read and ignores its late result', async () => {
    vi.useFakeTimers()
    let finish!: (rows: unknown) => void
    const onEvent = vi.fn()
    const executeJavaScript = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValue([{ sourceMessageId: 'fresh', speaker: 'assistant', text: 'Still listening', status: 'complete' }])
    const adapter = new ChatGPTAdapter({ executeJavaScript, isDestroyed: () => false } as never, onEvent, vi.fn())
    try {
      adapter.start()
      await vi.advanceTimersByTimeAsync(6000)
      expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ sourceMessageId: 'fresh' }))
      finish([{ sourceMessageId: 'stale', speaker: 'assistant', text: 'Old reply', status: 'complete' }])
      await Promise.resolve(); await Promise.resolve()
      expect(onEvent.mock.calls.some(([event]) => event.sourceMessageId === 'stale')).toBe(false)
    } finally { adapter.stop(); vi.useRealTimers() }
  })

  it('reads only attributable visible message text', () => {
    document.body.innerHTML = '<article data-testid="conversation-turn-1" data-message-author-role="assistant" data-message-id="a1">That makes sense.</article><article data-testid="conversation-turn-2" data-message-author-role="user" data-message-id="u1">I agree.</article><div>unattributed page chrome</div>'
    expect(parseChatGPTPage(document)).toEqual([
      { sourceMessageId: 'a1', speaker: 'assistant', text: 'That makes sense.', status: 'complete' },
      { sourceMessageId: 'u1', speaker: 'user', text: 'I agree.', status: 'complete' }
    ])
  })

  it('does not duplicate a nested message role inside a conversation turn', () => {
    document.body.innerHTML = '<article id="turn-1" data-testid="conversation-turn-1"><div data-message-author-role="assistant" data-message-id="a1">Hello there.</div></article>'
    expect(parseChatGPTPage(document)).toEqual([{ sourceMessageId: 'a1', speaker: 'assistant', text: 'Hello there.', status: 'complete' }])
  })

  it('reads the September ChatGPT message units without legacy role attributes or articles', () => {
    document.body.innerHTML = `<div data-content-search-unit-key="fallback-turn-0:0:user">
      <div data-user-message-bubble="true"><div data-search-result-target>Practice English</div><button>显示更多</button></div>
      <button>复制</button></div>
      <div data-content-search-unit-key="fallback-turn-0:2:assistant" data-chatgpt-search-message-ids="a1 a1">
      <h4 data-conversation-role="assistant">ChatGPT 说：</h4>
      <div data-chatgpt-selection-message-id="a1"><div data-markdown-text-style="assistant-message"><p>Hello.</p><p>How are you?</p></div></div></div>
      <div data-content-search-unit-key="fallback-turn-0:1:reasoning">Private thinking</div>`
    expect(parseChatGPTPage(document)).toEqual([
      { sourceMessageId: 'fallback-turn-0:0:user', speaker: 'user', text: 'Practice English', status: 'complete' },
      { sourceMessageId: 'a1', speaker: 'assistant', text: 'Hello.\nHow are you?', status: 'complete' }
    ])
  })

  it('finalizes a streamed current-format message when only the stop-button label changes', () => {
    vi.useFakeTimers()
    const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList)
    document.body.innerHTML = ''
    const adapter = new ChatGPTAdapter({ executeJavaScript: async (script: string) => window.eval(script), isDestroyed: () => false } as never, vi.fn(), vi.fn())
    try {
      adapter.start()
      document.body.innerHTML = '<button aria-label="停止"></button><div data-content-search-unit-key="t:0:assistant" data-chatgpt-search-message-ids="a1"><div data-markdown-text-style="assistant-message">Hello</div></div>'
      expect(window.eval('window.__speaksubDrain()')).toEqual([{ sourceMessageId: 'a1', speaker: 'assistant', text: 'Hello', status: 'streaming' }])
      document.querySelector('button')!.setAttribute('aria-label', '开始语音')
      expect(window.eval('window.__speaksubDrain()')).toEqual([{ sourceMessageId: 'a1', speaker: 'assistant', text: 'Hello', status: 'complete' }])
      expect(window.eval('window.__speaksubDrain()')).toEqual([])
    } finally { adapter.stop(); rects.mockRestore(); vi.useRealTimers() }
  })

  it('recovers after transient page execution failure and emits messages that already exist on the new document', async () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<div data-content-search-unit-key="t:0:assistant" data-chatgpt-search-message-ids="a1"><div data-markdown-text-style="assistant-message">Recovered reply</div></div>'
    const onEvent = vi.fn()
    const onUnsupported = vi.fn()
    const executeJavaScript = vi.fn().mockRejectedValueOnce(new Error('Execution context was destroyed')).mockImplementation(async (script: string) => window.eval(script))
    const adapter = new ChatGPTAdapter({ executeJavaScript, isDestroyed: () => false } as never, onEvent, onUnsupported)
    try {
      adapter.start()
      await vi.advanceTimersByTimeAsync(700)
      expect(onEvent).toHaveBeenCalledOnce()
      expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ sourceMessageId: 'a1', text: 'Recovered reply' }))
      expect(onUnsupported).not.toHaveBeenCalled()
      // A new document has no observer, even though its messages are present.
      window.eval('window.__speaksubStop()')
      document.body.innerHTML = '<div data-content-search-unit-key="t:0:assistant" data-chatgpt-search-message-ids="a2"><div data-markdown-text-style="assistant-message">New document reply</div></div>'
      await vi.advanceTimersByTimeAsync(350)
      expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMessageId: 'a2', text: 'New document reply' }))
    } finally { adapter.stop(); await Promise.resolve(); vi.useRealTimers() }
  })

  it('continues recovering after a persistent-read warning and discards late results after stop', async () => {
    vi.useFakeTimers()
    const onEvent = vi.fn()
    const onUnsupported = vi.fn()
    const executeJavaScript = vi.fn().mockRejectedValue(new Error('Page unavailable'))
    const adapter = new ChatGPTAdapter({ executeJavaScript, isDestroyed: () => false } as never, onEvent, onUnsupported)
    try {
      adapter.start()
      await vi.advanceTimersByTimeAsync(1_750)
      expect(onUnsupported).toHaveBeenCalledOnce()
      let finish!: (rows: unknown) => void
      executeJavaScript.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      await vi.advanceTimersByTimeAsync(350)
      adapter.stop()
      finish([{ sourceMessageId: 'stale', speaker: 'assistant', text: 'Late reply', status: 'complete' }])
      await Promise.resolve(); await Promise.resolve()
      expect(onEvent).not.toHaveBeenCalled()
    } finally { adapter.stop(); vi.useRealTimers() }
  })
})
