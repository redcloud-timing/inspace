// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeakSubApi } from '../shared/types'
import { builtinMethods } from '../shared/methodology-articles'
import type { MethodArticle } from '../shared/methodology'
import { MethodologyLibrary } from './MethodologyLibrary'

let container: HTMLDivElement; let root: ReturnType<typeof createRoot>; let articles: MethodArticle[]
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  articles = structuredClone(builtinMethods)
  window.speaksub = { methodology: {
    list: vi.fn(async () => ({ articles, warnings: [] })),
    save: vi.fn(async input => ({ ...input, id: '11111111-1111-4111-8111-111111111111', origin: 'personal', updatedAt: new Date().toISOString(), revision: 0, notes: '', pinned: false })),
    annotate: vi.fn(async (id, input) => ({ ...articles.find(article => article.id === id)!, ...input, revision: input.revision + 1 })),
    remove: vi.fn(async () => {}), openSource: vi.fn(async () => {})
  } } as unknown as SpeakSubApi
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
const render = () => act(async () => { root.render(<MethodologyLibrary/>); await Promise.resolve() })
const click = async (text: string) => act(async () => { [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes(text))!.click() })
const fill = async (selector: string, value: string) => act(async () => {
  const element = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
  Object.getOwnPropertyDescriptor(element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
})

describe('methodology reading and personal captures', () => {
  it('filters, reads an offline guide, opens its source and persists personal notes and a reminder', async () => {
    await render(); expect(container.querySelectorAll('.ml-tile')).toHaveLength(14)
    await click('记忆与词汇'); expect(container.querySelectorAll('.ml-tile')).toHaveLength(3)
    await click('先试着想起来'); expect(container.querySelector('.ml-reader')?.textContent).toContain('资料中的原则')
    await click('The Learning Scientists'); expect(window.speaksub.methodology.openSource).toHaveBeenCalledWith('https://www.learningscientists.org/blog/2016/6/23-1')
    await fill('.ml-notes textarea', '今天用 jazz 造句，明天再想一次')
    await click('保存心得')
    expect(window.speaksub.methodology.annotate).toHaveBeenCalledWith('method-retrieval', { revision: 0, pinned: false, notes: '今天用 jazz 造句，明天再想一次' })
    await click('置顶提醒'); expect(window.speaksub.methodology.annotate).toHaveBeenLastCalledWith('method-retrieval', expect.objectContaining({ revision: 1, pinned: true }))
    expect(container.querySelector('.ml-notes textarea')?.textContent).toContain('今天用 jazz')
  })
  it('captures a new link-only method and keeps an unsuccessful save editable for retry', async () => {
    await render(); await click('添加方法')
    await fill('.ml-editor input[maxlength="160"]', '我的新发现')
    await fill('.ml-editor input[type="url"]', 'https://example.com/listening')
    window.speaksub.methodology.save = vi.fn().mockRejectedValueOnce(new Error('磁盘写入失败')).mockResolvedValueOnce({ ...builtinMethods[0], id: '11111111-1111-4111-8111-111111111111', origin: 'personal', title: '我的新发现', body: '', sources: [{ title: '原文链接', url: 'https://example.com/listening' }] })
    await act(async () => container.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(container.textContent).toContain('磁盘写入失败')
    expect(container.querySelector<HTMLInputElement>('.ml-editor input[maxlength="160"]')!.value).toBe('我的新发现')
    await act(async () => container.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(window.speaksub.methodology.save).toHaveBeenLastCalledWith(expect.objectContaining({ title: '我的新发现', body: '', sources: [{ title: '原文链接', url: 'https://example.com/listening' }] }))
    expect(container.querySelector('.ml-reader')?.textContent).toContain('保存了原文链接')
  })
})
