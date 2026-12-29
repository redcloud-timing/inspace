import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LearningService } from './learning-service'
import { SpeakSubStore } from './store'
import type { PromptOverrides } from '../shared/prompt-templates'

const review = { topic: 'Daily life', summary: '练习了过去时', issues: [{ original: 'I go yesterday', improved: 'I went yesterday', reason: '过去时' }], vocabulary: [], nextPractice: '继续练习过去时', sentenceAnalyses: [] }
const dictionary = resolve('resources/dictionaries/ecdict-en-zh')
describe('web learning and local archives', () => {
  it('uses current saved review templates for both original reviews and retries, preserving the output contract', async () => {
    let overrides: PromptOverrides = { 'review.general': '重点检查过去时。', 'review.sentences': '用中文分步解释句子。', 'review.assessment': '谨慎评估，证据不足不评分。', 'review.scopeLight': '只指出妨碍理解的问题。', 'review.scopeNormal': '检查自然程度。', 'scene.daily': '不应出现在复盘中' }
    const ask = vi.fn(async (_prompt: string) => review)
    const service = new LearningService(dictionary, ask, () => overrides)
    await service.reviewWithSentences('I go yesterday', 'light')
    const prompt = ask.mock.calls[0][0]
    for (const value of ['重点检查过去时。', '用中文分步解释句子。', '谨慎评估', '只指出妨碍理解', 'sentenceAnalyses', 'I go yesterday']) expect(prompt).toContain(value)
    expect(prompt).not.toContain('检查自然程度。')
    expect(prompt).not.toContain('不应出现在复盘中')
    overrides = { ...overrides, 'review.general': '这次检查介词。' }
    await service.reviewWithSentences('I go yesterday', 'normal')
    expect(ask.mock.calls[1][0]).toContain('这次检查介词。')
    expect(ask.mock.calls[1][0]).toContain('检查自然程度。')
  })
  it('looks up words locally without sending any page request', async () => {
    const ask = vi.fn(); const service = new LearningService(dictionary, ask)
    expect((await service.lookup('hello')).definitions.length).toBeGreaterThan(0)
    await expect(service.lookup('qzxnonexistentword')).rejects.toThrow('本地词典')
    expect(ask).not.toHaveBeenCalled()
  })
  it('reviews learner turns while removing setup instructions and embedded metadata', async () => {
    const ask = vi.fn(async (_prompt: string) => review)
    const service = new LearningService(dictionary, ask)
    const result = await service.reviewWithSentences('source: chatgpt-web\n\n## Transcript\n\n### Me at now\n\nSECRET_SETUP\n\n### AI at now\n\nHello\n\n### Me at later\n\nI go yesterday\n<!-- speaksub-session:YWJj -->\n\n## Review\n\nOLD_REVIEW', 'light')
    expect(result.review.summary).toBe('练习了过去时')
    const prompt = ask.mock.calls[0][0]
    expect(prompt).toContain('I go yesterday')
    for (const text of ['SECRET_SETUP', 'speaksub-session:', 'OLD_REVIEW']) expect(prompt).not.toContain(text)
  })
  it('rejects missing sentence analyses instead of saving incomplete review data', async () => {
    await expect(new LearningService(dictionary, async () => review).reviewWithSentences('text', 'normal', [], [{ sourceMessageId: 'a1', text: 'Hello' }])).rejects.toThrow('句子分析不完整')
  })
  it('preserves setup-only sessions without opening another web chat for an empty review', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'speakhub-empty-review-'))
    try {
      const store = new SpeakSubStore(directory)
      const session = store.createSession({ topic: 'Video companion', source: 'chatgpt-web', mode: 'voice', correctionStrength: 'light' })
      store.upsertEvent({ id: 'setup', sourceMessageId: 'setup', sessionId: session.id, speaker: 'user', text: 'Learning material', isSetup: true, status: 'complete', receivedAt: new Date().toISOString() })
      store.endSession(session)
      const ask = vi.fn(async () => review)
      await expect(new LearningService(dictionary, ask).reviewWithSentences(store.readSessionMarkdown(session.id), 'light')).rejects.toThrow('没有采集到实际对话')
      expect(ask).not.toHaveBeenCalled()
      store.finalizeSession(session.id)
      expect(new SpeakSubStore(directory).getSessionDetail(session.id).transcript[0].text).toBe('Learning material')
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('preserves a failed review archive and can save a later successful web review', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'speakhub-web-review-'))
    try {
      const store = new SpeakSubStore(directory)
      const session = store.createSession({ topic: 'Daily', source: 'chatgpt-web', mode: 'text', correctionStrength: 'light' })
      store.upsertEvent({ id: 'u', sourceMessageId: 'u', sessionId: session.id, speaker: 'user', text: 'I go yesterday', status: 'complete', receivedAt: new Date().toISOString() })
      store.endSession(session)
      await expect(new LearningService(dictionary, async () => { throw Error('page unavailable') }).reviewWithSentences(store.readSessionMarkdown(session.id), 'light')).rejects.toThrow()
      store.finalizeSession(session.id)
      const reopened = new SpeakSubStore(directory)
      expect(reopened.getSessionDetail(session.id).transcript[0].text).toBe('I go yesterday')
      const result = await new LearningService(dictionary, async () => review).reviewWithSentences(reopened.readArchivedSessionMarkdown(session.id), 'light')
      reopened.saveArchivedReview(session.id, result.review, result.sentenceAnalyses)
      expect(new SpeakSubStore(directory).getSessionDetail(session.id).review?.issues).toHaveLength(1)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
