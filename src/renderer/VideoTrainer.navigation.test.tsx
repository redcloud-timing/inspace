// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { VideoTrainer } from './VideoTrainer'
import type { SpeakSubApi } from '../shared/types'
import type { TrainerMaterial } from '../shared/trainer'
import { defaultTrainerNetworkSettings } from '../shared/trainer-task'
vi.mock('./TrainerCompanionPanel', () => ({ TrainerCompanionPanel: () => null }))
let root: ReturnType<typeof createRoot>, container: HTMLDivElement
afterEach(async () => { await act(async () => root?.unmount()); container?.remove(); vi.restoreAllMocks() })
it('automatically synchronizes next/back only after the new progress is saved and blocks duplicate clicks', async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  const m: TrainerMaterial = { id: 'm', title: 'Material', kind: 'text', offset: 0, createdAt: '', updatedAt: '', sentences: [{ id: 'one', text: 'One sentence.' }, { id: 'two', text: 'Another sentence.' }], progress: { index: 0, mode: 'listen', rate: 1, loop: false, accent: 'en-US', voice: 'voice' } }
  let save!: () => void
  const progress = vi.fn(async (_id: string, next: TrainerMaterial['progress']) => { if (next.index === 1) await new Promise<void>(r => { save = r }) })
  const context = vi.fn(async () => ({}))
  window.speaksub = { trainer: { list: async () => ({ materials: [m], attempts: [] }), health: async () => ({}), voices: async () => ({}), progress, networkSettings: async () => ({ ...defaultTrainerNetworkSettings }) }, companion: { state: async () => ({ sessionId: 'same-session', source: { materialId: 'm', mode: 'listen' } }), onState: () => () => {}, onPrepareMedia: () => () => {}, context } } as unknown as SpeakSubApi
  await act(async () => { root.render(<VideoTrainer initial={{ materialId: 'm' }} onLearning={() => {}}/>); await Promise.resolve() })
  const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(label))!
  await act(async () => { button('下一句').click(); button('下一句').click() })
  expect(context).not.toHaveBeenCalled(); expect(button('上一句').disabled).toBe(true)
  await act(async () => { save(); await Promise.resolve() })
  expect(context).toHaveBeenCalledExactlyOnceWith({ sessionId: 'same-session', materialId: 'm', sentenceId: 'two' })
  await act(async () => button('上一句').click())
  expect(context).toHaveBeenLastCalledWith({ sessionId: 'same-session', materialId: 'm', sentenceId: 'one' })
  const endPractice = vi.fn(async () => ({ reviewPending: true }))
  Object.assign(window.speaksub, { endPractice })
  await act(async () => button('返回材料与导入').click())
  expect(endPractice).toHaveBeenCalledOnce()
  expect(container.querySelector('[aria-label="视频链接"]')).toBeTruthy()
})
