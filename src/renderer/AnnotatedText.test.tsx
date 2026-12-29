// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { AnnotatedText } from './AnnotatedText'
import type { SpeakSubApi } from '../shared/types'

let container: HTMLDivElement, root: ReturnType<typeof createRoot>
const source = { type: 'session' as const, sessionId: '00000000-0000-4000-8000-000000000001', messageId: 'message-1' }
const text = 'Take your shoes off. Then come in.'
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  window.speaksub = { saveTextAnnotation: vi.fn(async () => ({ id: 'card' })) } as unknown as SpeakSubApi
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
const render = (value = text, disabled = false) => act(async () => root.render(<AnnotatedText text={value} source={source} disabled={disabled}><span className="normal-text">{value}</span></AnnotatedText>))
const click = (label: string) => act(async () => { const button = [...container.querySelectorAll('button')].find(b => b.textContent === label)!; expect(button).toBeTruthy(); button.click() })
const changeNote = (note: string) => act(async () => { const area = container.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, note); area.dispatchEvent(new Event('input', { bubbles: true })) })

describe('inline word and sentence annotations', () => {
  it('selects nonadjacent words, toggles a word off and saves optional authored notes', async () => {
    await render(); expect(container.querySelector('.normal-text')).toBeTruthy()
    await click('批注'); await click('Take'); await click('your'); await click('your'); await click('off')
    expect(container.querySelector('.annotation-preview')?.textContent).toBe('Take … off')
    await changeNote('脱下，动词可以分开。'); await click('保存收藏')
    expect(window.speaksub.saveTextAnnotation).toHaveBeenCalledWith({ source, sourceText: text, words: [0, 3], wholeSentence: false, annotation: '脱下，动词可以分开。' })
    expect(container.querySelector('[role=status]')?.textContent).toBe('已收藏')
  })
  it('selects an individual sentence from a multi-sentence message and allows empty notes', async () => {
    await render(); await click('批注'); await click('第 2 句')
    expect(container.querySelector('.annotation-preview')?.textContent).toBe('Then come in.')
    await click('保存收藏')
    expect(window.speaksub.saveTextAnnotation).toHaveBeenCalledWith(expect.objectContaining({ words: [4, 5, 6], wholeSentence: true, annotation: '' }))
  })
  it('retains selection and note on failure, allows retry and prevents repeated saves in flight', async () => {
    let fail!: (e: Error) => void
    vi.mocked(window.speaksub.saveTextAnnotation).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    await render(); await click('批注'); await click('Take'); await changeNote('我的理解')
    await click('保存收藏'); await click('保存中…')
    expect(window.speaksub.saveTextAnnotation).toHaveBeenCalledTimes(1)
    await act(async () => fail(new Error('存储失败')))
    expect(container.querySelector('[role=alert]')?.textContent).toContain('存储失败')
    expect(container.querySelector('textarea')?.value).toBe('我的理解')
    await click('保存收藏'); expect(window.speaksub.saveTextAnnotation).toHaveBeenCalledTimes(2)
  })
  it('invalidates old selections on streaming text, source replacement and locking without writing', async () => {
    await render(); await click('批注'); await click('off'); await changeNote('未提交')
    await render('A new message.'); expect(container.querySelector('.annotation-editor')).toBeNull()
    await click('批注'); await click('A'); await render('A new message.', true)
    expect(container.querySelector('.annotation-toggle')).toBeNull()
    expect(window.speaksub.saveTextAnnotation).not.toHaveBeenCalled()
  })
  it('clears selection and cancels without saving', async () => {
    await render(); await click('批注'); await click('Take'); await click('清空')
    expect(container.querySelectorAll('.annotation-word[aria-pressed=true]')).toHaveLength(0)
    await click('取消'); expect(container.querySelector('.annotation-editor')).toBeNull()
    expect(window.speaksub.saveTextAnnotation).not.toHaveBeenCalled()
  })
})
