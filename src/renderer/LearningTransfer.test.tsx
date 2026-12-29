// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LearningTransfer } from './LearningTransfer'
import type { TransferPreview } from '../shared/learning-transfer'
import type { SpeakSubApi } from '../shared/types'

let container: HTMLDivElement, root: ReturnType<typeof createRoot>
const counts = { conversations: 1, cards: 3, events: 5, materials: 1, attempts: 1 }
const preview: TransferPreview = { token: 'token', fileName: '学习.zip', createdAt: '2026-10-15T04:00:00.000Z', counts, added: counts, duplicates: 2, conflicts: [], warnings: ['部分原声音频缺失'], mediaBytes: 1024 }
const onImported = vi.fn(), onBusy = vi.fn(), prepare = vi.fn().mockResolvedValue(undefined)
beforeEach(() => {
  vi.clearAllMocks(); (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  window.speaksub = { transfer: { export: vi.fn().mockResolvedValue({ path: 'E:/学习.zip', warnings: [] }), preview: vi.fn().mockResolvedValue(preview), import: vi.fn().mockResolvedValue({ directory: 'E:/new', previousDirectory: 'E:/old', added: counts }), cancel: vi.fn().mockResolvedValue(undefined) } } as unknown as SpeakSubApi
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
async function render() { await act(async () => root.render(<LearningTransfer disabled={false} prepare={prepare} onBusy={onBusy} onImported={onImported}/>)) }
async function click(text: string) { const button = [...container.querySelectorAll('button')].find(b => b.textContent === text)!; await act(async () => button.click()) }
it('requires preview, discloses missing media and only imports after the user confirms', async () => {
  await render(); await click('选择迁移包')
  expect(window.speaksub.transfer.import).not.toHaveBeenCalled()
  expect(container.textContent).toContain('3 张卡片'); expect(container.textContent).toContain('部分原声音频缺失'); expect(container.textContent).toContain('当前目录完整保留')
  const checkbox = container.querySelector('input')!
  await act(async () => checkbox.click()); await click('确认导入')
  expect(window.speaksub.transfer.import).toHaveBeenCalledWith('token', false)
  expect(onImported).toHaveBeenCalledWith('E:/new', undefined)
  expect(container.textContent).toContain('原档案保留在：E:/old')
})
it('blocks conflicts and releases the staged package on cancel', async () => {
  vi.mocked(window.speaksub.transfer.preview).mockResolvedValue({ ...preview, conflicts: ['卡片：id'] })
  await render(); await click('选择迁移包')
  expect([...container.querySelectorAll('button')].find(b => b.textContent === '确认导入')!.disabled).toBe(true)
  await click('取消'); expect(window.speaksub.transfer.cancel).toHaveBeenCalledWith('token')
  expect(container.textContent).not.toContain('导入前确认')
})
it('prevents double export and reports errors without claiming success', async () => {
  let reject!: (error: Error) => void
  vi.mocked(window.speaksub.transfer.export).mockImplementation(() => new Promise((_ok, no) => { reject = no }))
  await render(); await click('导出学习迁移包'); await click('导出学习迁移包')
  expect(window.speaksub.transfer.export).toHaveBeenCalledTimes(1)
  await act(async () => reject(new Error('磁盘空间不足')))
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('磁盘空间不足')
  expect(container.textContent).not.toContain('迁移包已保存')
  expect(onBusy).toHaveBeenLastCalledWith(false)
})
