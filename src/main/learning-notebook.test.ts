import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LearningNotebook } from './learning-notebook'
import { SpeakSubStore } from './store'
import { LearningService } from './learning-service'
import { cardPracticePrompt, learningTurns, localDateKey, planCards, type CardAIUpdate, type LearningCard } from '../shared/learning-notebook'
import type { SessionArchiveDetail } from '../shared/types'

let directory: string; let now: Date; let notebook: LearningNotebook
const session = (): SessionArchiveDetail => ({ id: randomUUID(), topic: '音乐', startedAt: '2026-10-14T15:58:00.000Z', endedAt: '2026-10-14T16:05:00.000Z', status: 'completed', durationSeconds: 420, correctionStrength: 'light', source: 'chatgpt-web', favoriteWords: ['jazz'], hasReview: false, transcript: [
  { speaker: 'user', text: 'SECRET SETUP', isSetup: true, receivedAt: '2026-10-14T15:58:00.000Z' },
  { speaker: 'assistant', text: 'What music do you like?', isSetup: false, receivedAt: '2026-10-14T15:59:00.000Z' },
  { speaker: 'user', text: 'I listen to jazz while I work.', isSetup: false, receivedAt: '2026-10-14T16:02:00.000Z' }
] })
const update = (card: LearningCard): CardAIUpdate => ({ cardId: card.id, explanation: '爵士乐；listen to jazz', example: 'I listen to jazz while I work.', question: '什么音乐适合周末？', reason: '用户谈到了自己听音乐的场景。', observation: 'independent', evidence: { turnIndex: 1, quote: 'I listen to jazz while I work.' } })
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'speakhub-notebook-')); now = new Date('2026-10-15T04:00:00.000Z'); notebook = new LearningNotebook(directory, () => now) })
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

describe('durable learning cards', () => {
  it('imports legacy marks once, keeps history snapshots and never resets edited progress', () => {
    const archived = session(); notebook.syncArchives([archived]); const card = notebook.view([archived]).cards[0]
    const rated = notebook.rate(card.id, 'independent')
    notebook.edit(card.id, { ...rated, explanation: '我的解释', personal: '我喜欢爵士乐' })
    notebook.syncArchives([archived]); notebook.syncArchives([archived])
    const restarted = new LearningNotebook(directory, () => now).view([archived])
    expect(restarted.cards).toHaveLength(1)
    expect(restarted.cards[0]).toMatchObject({ explanation: '我的解释', repetitions: 1, intervalDays: 3 })
    expect(restarted.events[0].snapshot.explanation).toBe('')
  })
  it('counts both dates of an overnight conversation, but not a setup-only session', () => {
    const archived = session()
    // Construct timestamps in local time so this test is independent of the host zone.
    archived.transcript[1].receivedAt = new Date(2026, 9, 14, 23, 59).toISOString()
    archived.transcript[2].receivedAt = new Date(2026, 9, 15, 0, 2).toISOString()
    expect(notebook.view([archived]).days.map(day => day.date).sort()).toEqual(['2026-10-14', '2026-10-15'])
    expect(notebook.day('2026-10-15', [archived]).sessions).toHaveLength(1)
    expect(notebook.view([{ ...archived, transcript: [archived.transcript[0]] }]).days).toHaveLength(0)
  })
  it('persists evidence-based AI changes, pins examples, prevents duplicate scheduling, and undoes', () => {
    const archived = session(); const card = notebook.create({ title: 'jazz', kind: 'word', example: 'PINNED', examplePinned: true, personal: '我的真实联系' })
    notebook.bindPractice(archived.id, [card]); expect(notebook.applyAI(archived, [update(card)])).toEqual([])
    let view = new LearningNotebook(directory, () => now).view([archived])
    expect(view.cards[0]).toMatchObject({ example: 'PINNED', personal: '我的真实联系', repetitions: 1, intervalDays: 3 })
    notebook.applyAI(archived, [update(card)]); expect(notebook.view([]).cards[0].repetitions).toBe(1)
    const change = view.events.find(event => event.type === 'ai-updated')!
    notebook.undo(change.id); view = notebook.view([])
    expect(view.cards[0]).toMatchObject({ explanation: '', repetitions: 0, example: 'PINNED' })
    expect(view.events.find(event => event.id === change.id)?.undone).toBe(true)
    expect(notebook.reviewCards(archived.id)).toEqual([])
  })
  it('rejects fabricated evidence, assistant-only mastery, and concurrent overwrite', () => {
    const archived = session(); const card = notebook.create({ title: 'jazz', kind: 'word' }); notebook.bindPractice(archived.id, [card])
    expect(notebook.applyAI(archived, [{ ...update(card), evidence: { turnIndex: 1, quote: 'fabricated' } }])[0]).toContain('缺少有效')
    expect(notebook.applyAI(archived, [{ ...update(card), evidence: { turnIndex: 0, quote: 'What music do you like?' } }])[0]).toContain('缺少有效')
    const edited = notebook.edit(card.id, { ...card, explanation: '人工修改' })
    expect(notebook.applyAI(archived, [update(card)])[0]).toContain('后续修改')
    expect(notebook.view([]).cards[0]).toEqual(edited)
  })
  it('does not schedule mastery from supplementary content without observed learner performance', () => {
    const archived = session(); const card = notebook.create({ title: 'jazz', kind: 'word' }); notebook.bindPractice(archived.id, [card])
    notebook.applyAI(archived, [{ ...update(card), observation: 'not-observed', evidence: { turnIndex: 0, quote: 'What music do you like?' } }])
    expect(notebook.view([]).cards[0]).toMatchObject({ repetitions: 0, nextReviewAt: card.nextReviewAt, explanation: '爵士乐；listen to jazz' })
  })
  it('bounds daily work, excludes paused/reference cards and schedules from real review time', () => {
    for (let index = 0; index < 20; index++) notebook.create({ title: `word ${index}`, kind: 'word' })
    const cards = notebook.view([]).cards
    notebook.edit(cards[0].id, { ...cards[0], status: 'paused' }); notebook.edit(cards[1].id, { ...cards[1], status: 'reference' })
    expect(planCards(notebook.view([]).cards, 8, now)).toHaveLength(3)
    expect(planCards(notebook.view([]).cards, 3, now)[0].id).toBe(cards[2].id)
    expect(notebook.rate(cards[2].id, 'again').nextReviewAt).toBe('2026-10-15T04:10:00.000Z')
    now = new Date('2026-11-15T04:00:00.000Z')
    expect(notebook.rate(cards[3].id, 'independent').nextReviewAt).toBe('2026-11-18T04:00:00.000Z')
  })
  it('recovers a validated backup without overwriting it with corrupted state', () => {
    const card = notebook.create({ title: 'jazz', kind: 'word' }); notebook.rate(card.id, 'independent')
    writeFileSync(join(directory, 'learning-notebook.json'), '{broken')
    const recovered = new LearningNotebook(directory, () => now)
    expect(recovered.view([]).warnings).toHaveLength(1)
    expect(recovered.view([]).cards).toHaveLength(1)
    recovered.create({ title: 'music', kind: 'word' })
    expect(JSON.parse(readFileSync(join(directory, 'learning-notebook.json.bak'), 'utf8')).cards).toHaveLength(1)
    expect(new LearningNotebook(directory).view([]).cards).toHaveLength(2)
  })
  it('fails closed on two corrupt files instead of erasing the archive', () => {
    writeFileSync(join(directory, 'learning-notebook.json'), '{broken'); writeFileSync(join(directory, 'learning-notebook.json.bak'), '{also broken')
    expect(() => new LearningNotebook(directory)).toThrow('原文件已保留')
    expect(readFileSync(join(directory, 'learning-notebook.json'), 'utf8')).toBe('{broken')
  })
  it('keeps legacy vocabulary review dates and records new word marks at their real time', () => {
    const archived = session()
    notebook.syncArchives([archived], [{ id: randomUUID(), normalizedTerm: 'jazz', term: 'jazz', meaning: '爵士乐', familiarity: 'mastered', firstSavedAt: archived.startedAt, lastSavedAt: archived.startedAt, lastReviewedAt: '2026-10-14T04:00:00.000Z', nextReviewAt: '2026-10-28T04:00:00.000Z', occurrenceCount: 1, sessionIds: [archived.id] }])
    expect(notebook.view([]).cards[0]).toMatchObject({ nextReviewAt: '2026-10-28T04:00:00.000Z', intervalDays: 14, lastRating: 'independent' })
    const second = { ...session(), favoriteWords: ['relax'] }
    notebook.captureWord(second.id, 'relax', 1)
    notebook.syncArchives([second])
    expect(notebook.view([]).events.filter(event => event.snapshot.title === 'relax')).toHaveLength(1)
    expect(notebook.view([]).events.find(event => event.snapshot.title === 'relax')!.at).toBe(now.toISOString())
  })
  it('captures the selected original immediately on an existing word and retains it across later marks and restart',()=>{
    const card=notebook.create({title:'notice',kind:'word',example:'An unrelated example.'})
    const first=randomUUID();notebook.captureWord(first,'notice',2,'exact-message','Did you notice the difference?')
    const stored=notebook.snapshot().cards.find(item=>item.id===card.id)!
    expect(stored.wordDetails?.originalSentence).toBe('Did you notice the difference?')
    expect(stored.repetitions).toBe(0)
    notebook.captureWord(randomUUID(),'notice',0,'later-message','I notice small details.')
    const restored=new LearningNotebook(directory).snapshot()
    expect(restored.cards[0].wordDetails?.originalSentence).toBe('Did you notice the difference?')
    expect(restored.events.find(event=>event.source?.messageId==='exact-message')?.quote).toBe('Did you notice the difference?')
    expect(restored.events.at(-1)?.quote).toBe('I notice small details.')
  })
  it('rejects malformed or missing card updates while preserving the original archive', async () => {
    const card = notebook.create({ title: 'jazz', kind: 'word' })
    const response = { topic: '音乐', summary: '小结', issues: [], vocabulary: [], nextPractice: '', sentenceAnalyses: [] }
    const service = new LearningService(resolve('resources/dictionaries/ecdict-en-zh'), async () => response)
    await expect(service.reviewWithSentences('archive', 'light', [], [], { cards: [card], turns: [] })).rejects.toThrow('卡片复盘不完整')
    expect(notebook.view([]).cards[0].repetitions).toBe(0)
  })
  it('uses explicit setup flags and preserves a first genuine user turn on review', async () => {
    const store = new SpeakSubStore(directory, () => now)
    const current = store.createSession({ topic: '音乐', source: 'chatgpt-web', mode: 'text', correctionStrength: 'light' })
    store.upsertEvent({ id: 'u', sourceMessageId: 'u', sessionId: current.id, speaker: 'user', text: 'FIRST REAL LEARNER TURN', receivedAt: now.toISOString(), status: 'complete', isSetup: false })
    const ask = vi.fn(async (_prompt: string) => ({ topic: '音乐', summary: '小结', issues: [], vocabulary: [], nextPractice: '', sentenceAnalyses: [] }))
    await new LearningService(resolve('resources/dictionaries/ecdict-en-zh'), ask).reviewWithSentences(store.readSessionMarkdown(current.id), 'light')
    expect(ask.mock.calls[0][0]).toContain('FIRST REAL LEARNER TURN')
  })
  it('runs a card conversation through archive, web review validation, persistence and restart', async () => {
    const store = new SpeakSubStore(directory, () => now)
    const card = store.notebook.create({ title: 'jazz', kind: 'word', personal: '工作时听音乐' })
    const practice = store.createSession({ topic: '卡片练习', source: 'chatgpt-web', mode: 'text', correctionStrength: 'light' })
    store.notebook.bindPractice(practice.id, [card])
    const prompt = cardPracticePrompt([card], { cardIds: [card.id], minutes: 8, theme: '音乐' }, '')
    expect(prompt).toContain('工作时听音乐'); expect(prompt).toContain('不在问题里泄露')
    session().transcript.forEach((turn, index) => store.upsertEvent({ ...turn, id: String(index), sourceMessageId: String(index), sessionId: practice.id, receivedAt: now.toISOString(), status: 'complete' }))
    store.endSession(practice); store.finalizeSession(practice.id)
    const archived = store.getSessionDetail(practice.id)
    expect(learningTurns(archived)).toHaveLength(2)
    const response = { topic: '音乐', summary: '聊了工作和音乐', issues: [], vocabulary: [], nextPractice: '描述偏好', sentenceAnalyses: [], cardUpdates: [update(card)] }
    const ask = vi.fn(async (_prompt: string) => response)
    const service = new LearningService(resolve('resources/dictionaries/ecdict-en-zh'), ask)
    const result = await service.reviewWithSentences(store.readArchivedSessionMarkdown(practice.id), 'light', [], [], { cards: store.notebook.reviewCards(practice.id), turns: learningTurns(archived) })
    expect(ask.mock.calls[0][0]).not.toContain('SECRET SETUP')
    expect(ask.mock.calls[0][0]).toContain('turnIndex')
    store.saveArchivedReview(practice.id, result.review); store.notebook.applyAI(archived, result.cardUpdates!)
    const restarted = new SpeakSubStore(directory, () => now)
    expect(restarted.notebook.view([]).cards[0]).toMatchObject({ repetitions: 1, example: response.cardUpdates[0].example })
    expect(restarted.notebook.day(localDateKey(now), restarted.learningArchives()).events.some(event => event.type === 'ai-updated')).toBe(true)
    expect(restarted.getSessionDetail(practice.id).review?.summary).toBe('聊了工作和音乐')
  })
})
