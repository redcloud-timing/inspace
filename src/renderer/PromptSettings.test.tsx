// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PromptSettings } from './PromptSettings'
import { defaultPracticePreferences, type PracticePreferences } from '../shared/practice-options'
import { promptTemplateKeys } from '../shared/prompt-templates'
import type { SpeakSubApi } from '../shared/types'

let container: HTMLDivElement, root: ReturnType<typeof createRoot>, saved: PracticePreferences
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container); saved = structuredClone(defaultPracticePreferences)
  window.speaksub = {} as SpeakSubApi
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
const button = (name: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === name) ?? [...container.querySelectorAll('button')].find(b => b.textContent?.includes(name))!
const choose = (label: string, value: string) => act(async () => { const select = [...container.querySelectorAll('label')].find(l => l.textContent?.startsWith(label))!.querySelector('select')!; select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
async function render() {
  function Harness() { const [preferences, setPreferences] = useState(saved); return <PromptSettings preferences={preferences} disabled={false} onChange={patch => setPreferences(p => { saved = { ...p, ...patch }; return saved })}/> }
  await act(async () => root.render(<Harness/>)); await act(async () => button('提示词设置').click())
}
it('exposes every editable template, shows when prompts are sent, and previews edits without sending messages', async () => {
  const start = vi.fn(); window.speaksub.startPractice = start
  await render(); expect(container.textContent).toContain('视频 · 切句／聊当前句'); expect(container.textContent).toContain('未换句不重发')
  const exposed = new Set<string>()
  for (const name of ['进阶', '视频陪练', '书籍精读', '重点卡片', '高级']) {
    await act(async () => button(name).click())
    container.querySelectorAll('option').forEach(option => { if (promptTemplateKeys.includes(option.value as typeof promptTemplateKeys[number])) exposed.add(option.value) })
  }
  expect([...exposed].sort()).toEqual([...promptTemplateKeys].sort())
  await act(async () => button('视频陪练').click()); await choose('选择视频陪练提示词', 'video.listen')
  await act(async () => { const editor = container.querySelector<HTMLTextAreaElement>('#prompt-video')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, '用生活问题帮我练习当前表达。'); editor.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(saved.promptOverrides['video.listen']).toBe('用生活问题帮我练习当前表达。')
  await act(async () => button('书籍精读').click()); await choose('选择书籍精读提示词', 'book.voice')
  await act(async () => { const editor = container.querySelector<HTMLTextAreaElement>('#prompt-book')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, '请只用英语讨论当前书文。'); editor.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(saved.promptOverrides['book.voice']).toBe('请只用英语讨论当前书文。')
  await act(async () => button('完整流程').click())
  expect(container.querySelector<HTMLTextAreaElement>('#flow-prompt-preview')?.value).toContain('用生活问题帮我练习当前表达。')
  await choose('预览发送步骤', 'video-context')
  expect(container.querySelector<HTMLTextAreaElement>('#flow-prompt-preview')?.value).toContain('接下来进行到第 1 句')
  expect(container.querySelector<HTMLTextAreaElement>('#flow-prompt-preview')?.value).not.toContain('你是陪我学习视频材料')
  await choose('本次固定陪练方式', 'flow'); expect(container.textContent).toContain('整篇陪练开场已提供全文')
  expect(start).not.toHaveBeenCalled()
})
