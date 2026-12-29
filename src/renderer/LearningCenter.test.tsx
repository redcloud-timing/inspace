// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeakSubApi, SessionArchiveDetail } from '../shared/types'
import { localDateKey, type LearningCard, type LearningNotebookView, type LearningDay } from '../shared/learning-notebook'
import { LearningCenter } from './LearningCenter'

const card: LearningCard = { id: '22222222-2222-4222-8222-222222222222', title: 'jazz', kind: 'word', goal: '表达音乐偏好', explanation: '爵士乐', personal: '工作时听音乐', example: 'I listen to jazz while I work.', examplePinned: false, question: '', status: 'learning', createdAt: '2026-10-10T04:00:00.000Z', updatedAt: '2026-10-10T04:00:00.000Z', nextReviewAt: '2026-10-10T04:00:00.000Z', intervalDays: 0, repetitions: 0, revision: 0 }
const detail: SessionArchiveDetail = { id: '11111111-1111-4111-8111-111111111111', topic: '音乐与工作', startedAt: '2026-10-15T04:00:00.000Z', status: 'completed', durationSeconds: 300, correctionStrength: 'light', source: 'chatgpt-web', favoriteWords: ['jazz'], hasReview: false, transcript: [{ speaker: 'user', text: 'SECRET SETUP', isSetup: true }, { speaker: 'assistant', text: 'What music do you like?', isSetup: false }, { speaker: 'user', text: 'I like jazz.', isSetup: false }] }
let container: HTMLDivElement; let root: ReturnType<typeof createRoot>; let snapshot: LearningNotebookView
let practice: ReturnType<typeof vi.fn>
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-15T12:00:00'))
  container = document.createElement('div'); document.body.append(container); root = createRoot(container); practice = vi.fn()
  snapshot = { cards: [structuredClone(card)], events: [], days: [{ date: '2026-10-15', conversations: 1, marks: 1, reviews: 0 }], interests: '音乐', minutes: 8, warnings: [] }
  window.speaksub = {
    study: { start:vi.fn(async()=>({runId:'11111111-1111-4111-8111-111111111111',offerId:'44444444-4444-4444-8444-444444444444',card,activity:'understand',reason:'先回顾这个重点。',requestedProvider:'local',usedProvider:'local',pendingAI:false})),next:vi.fn(async()=>({runId:'11111111-1111-4111-8111-111111111111',offerId:'44444444-4444-4444-8444-444444444444',requestedProvider:'local',usedProvider:'local',pendingAI:false,reason:''})),act:vi.fn(async()=>{}),end:vi.fn(async()=>{}) },
    getLearningNotebook: vi.fn(async () => snapshot), getLearningDay: vi.fn(async date => ({ date, sessions: date === '2026-10-15' ? [detail] : [], events: [] })),
    getSessionDetail: vi.fn(async () => detail), reviewLearningCard: vi.fn(async () => card), createLearningCard: vi.fn(async input => ({ ...card, ...input })),
    editLearningCard: vi.fn(async () => card), saveLearningPreferences: vi.fn(async () => undefined),
    regenerateSessionReview: vi.fn(async () => ({ ...detail, review: { topic: '音乐', summary: '谈到了工作时的音乐偏好', vocabulary: [], issues: [], nextPractice: '说明原因' } }))
  } as unknown as SpeakSubApi
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers() })
const render = async () => act(async () => { root.render(<LearningCenter onPracticeCards={practice}/>); await Promise.resolve() })
const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes(text))!
const click = async (text: string) => act(async () => { button(text).click() })
describe('calendar learning center', () => {
  it('opens a day and its original transcript while excluding setup', async () => {
    await render()
    expect(container.querySelector('[aria-label="2026-10-15，有学习记录"]')).not.toBeNull()
    await click('音乐与工作')
    expect(container.textContent).toContain('I like jazz.')
    expect(container.textContent).not.toContain('SECRET SETUP')
    await click('生成复盘')
    expect(window.speaksub.regenerateSessionReview).toHaveBeenCalledWith(detail.id)
    expect(container.textContent).toContain('谈到了工作时的音乐偏好')
  })
  it('uses the actual turn index when creating a card from the original conversation', async () => {
    await render(); await click('音乐与工作'); await click('记为重点'); await click('保存卡片')
    expect(window.speaksub.createLearningCard).toHaveBeenCalledWith(expect.objectContaining({ title: 'What music do you like?', source: { sessionId: detail.id, turnIndex: 0 } }))
  })
  it('shows the whole card and uses next as the remembered confirmation', async () => {
    await render();expect(container.querySelector('.study-panel')?.textContent).toContain('爵士乐')
    await click('下一张');expect(window.speaksub.study.act).toHaveBeenLastCalledWith('44444444-4444-4444-8444-444444444444','remembered')
    expect(container.textContent).toContain('暂无待复习卡片')
  })
  it('keeps deeper conversation on the existing exact-card ChatGPT flow', async () => {
    await render(); await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="与 ChatGPT 深入学习当前卡片"]')!.click())
    expect(practice).toHaveBeenCalledWith({ cardIds: [card.id], minutes: 8, theme: '' })
  })
  it('opens the same compact content in the library and binds AI to the exact card', async () => {
    await render();await click('我的卡片');await click('jazz')
    expect(container.querySelector('dialog')?.textContent).toContain('爵士乐');expect(container.querySelector('dialog')?.textContent).toContain('I listen to jazz while I work.')
    expect(button('再回忆一次')).toBeUndefined();expect(practice).not.toHaveBeenCalled()
    await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="与 AI 深入学习"]')!.click())
    expect(practice).toHaveBeenCalledWith({cardIds:[card.id],minutes:8,theme:''})
    await click('下一张');expect(window.speaksub.reviewLearningCard).toHaveBeenCalledWith(card.id,'remembered')
  })
  it('does not let a slow previous date replace the current date', async () => {
    await render()
    let finish!: (day: LearningDay) => void
    window.speaksub.getLearningDay = vi.fn(date => date === '2026-10-14' ? new Promise<LearningDay>(resolve => { finish = resolve }) : Promise.resolve({ date, sessions: [], events: [] }))
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="2026-10-14，无学习记录"]')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="2026-10-13，无学习记录"]')!.click())
    await act(async () => finish({ date: '2026-10-14', sessions: [{ ...detail, topic: 'STALE RESULT' }], events: [] }))
    expect(container.textContent).not.toContain('STALE RESULT')
    expect(container.querySelector('.lc-day h2')?.textContent).toContain('13')
  })
  it('shows an historical card snapshot independently of its newer content', async () => {
    const event = { id: '33333333-3333-4333-8333-333333333333', cardId: card.id, at: new Date().toISOString(), type: 'created' as const, note: '原始标记', snapshot: { ...card, explanation: 'OLD MEANING' } }
    window.speaksub.getLearningDay = vi.fn(async () => ({ date: localDateKey(new Date()), sessions: [], events: [event] }))
    await render(); await click('原始标记')
    expect(container.querySelector('dialog')?.textContent).toContain('OLD MEANING')
    await click('打开卡片最新版')
    expect(container.querySelector('dialog')?.textContent).toContain('爵士乐')
    expect(container.querySelector('dialog')?.textContent).not.toContain('OLD MEANING')
  })
})
