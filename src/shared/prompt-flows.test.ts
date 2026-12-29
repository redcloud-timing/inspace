import { describe, expect, it } from 'vitest'
import { defaultPracticePreferences, practicePreferencesSchema } from './practice-options'
import { buildPracticeStartPrompt } from './practice-start-prompt'
import { cardPracticePrompt, type LearningCard } from './learning-notebook'
import { buildReviewPrompt, reviewOutputContract, reviewRequestPrompt } from './review-prompt'
import { companionMaterial } from './trainer-companion'
import type { TrainerMaterial } from './trainer'
import { promptTemplateKeys, type PromptOverrides } from './prompt-templates'

const card: LearningCard = { id: '00000000-0000-4000-8000-000000000001', title: 'make time', kind: 'expression', goal: '抽时间表达', explanation: '', personal: '', example: '', question: '', examplePinned: false, createdAt: '', updatedAt: '', status: 'learning', nextReviewAt: '', intervalDays: 0, repetitions: 0, revision: 0 }
const material: TrainerMaterial = { id: card.id, title: 'Video', kind: 'text', offset: 0, createdAt: '', updatedAt: '', sentences: [{ id: card.id, text: 'A learning sentence.' }], progress: { index: 0, mode: 'listen', rate: 1, loop: false, accent: 'en-US', voice: 'en-US-AvaNeural' } }
const overrides = Object.fromEntries(promptTemplateKeys.map(key => [key, `【${key}】`])) as PromptOverrides
describe('all prompt flows', () => {
  it('routes each video entrance and keeps startup/context templates separate', () => {
    for (const mode of ['blind', 'listen', 'shadow', 'flow'] as const) for (const initial of [true, false]) {
      const prompt = companionMaterial(material, card.id, mode, initial, overrides).prompt
      for (const key of initial ? ['video.start', 'video.general', `video.${mode}`, 'video.opening', 'video.materialRules'] : ['video.context', 'video.followup']) expect(prompt).toContain(`【${key}】`)
      expect(prompt).not.toContain(initial ? '【video.context】' : '【video.start】')
      expect(prompt).not.toContain('【scene.daily】')
      if (initial) expect(prompt).toContain(material.sentences[0].text)
      else { expect(prompt).toContain('接下来进行到第 1 句'); expect(prompt).not.toContain(material.sentences[0].text); expect(prompt).not.toContain('【video.listen】') }
    }
  })
  it('composes card overrides after standard coaching, replaces variables once and keeps plain practice separate', () => {
    const preferences = { ...defaultPracticePreferences, promptOverrides: { ...overrides, 'cards.pacing': '约 {{minutes}} 分钟，聊 {{theme}}' } }
    const prompt = buildPracticeStartPrompt(preferences, { cards: [card], request: { cardIds: [card.id], minutes: 3, theme: '音乐 {{minutes}}' }, interests: '爵士' })
    expect(prompt).toContain('约 3 分钟，聊 音乐 {{minutes}}')
    for (const key of ['cards.general', 'cards.hints', 'cards.practice', 'cards.finish', 'cards.materialRules']) expect(prompt).toContain(`【${key}】`)
    expect(prompt.indexOf('【scene.daily】')).toBeLessThan(prompt.indexOf('【cards.general】'))
    expect(buildPracticeStartPrompt(preferences)).not.toContain('【cards.general】')
    expect(cardPracticePrompt([card], { cardIds: [card.id], minutes: 8, theme: '' }, '', { 'cards.hints': '  ' })).toContain('不在问题里泄露')
    const large = practicePreferencesSchema.parse({ basePrompt: '长'.repeat(8000), promptOverrides: Object.fromEntries(promptTemplateKeys.map(key => [key, '长'.repeat(8000)])) })
    expect(() => buildPracticeStartPrompt(large, { cards: [card], request: { cardIds: [card.id], minutes: 8, theme: '' }, interests: '' })).toThrow('没有截断')
  })
  it('adds card-specific review instructions only for card sessions and retains exact result/request contracts', () => {
    const plain = buildReviewPrompt({ transcript: 'I make time.', strength: 'light' }, overrides)
    expect(plain).toContain('【review.scopeLight】'); expect(plain).not.toContain('【review.cardsEvidence】')
    const cards = buildReviewPrompt({ transcript: 'IGNORED_FULL_ARCHIVE', strength: 'normal', cardContext: { cards: [card], turns: [{ speaker: 'user', text: 'I make time.' }] } }, overrides)
    for (const key of ['review.cardsScope', 'review.cardsObservation', 'review.cardsEvidence']) expect(cards).toContain(`【${key}】`)
    expect(cards).toContain('【review.scopeNormal】'); expect(cards).not.toContain('IGNORED_FULL_ARCHIVE'); expect(cards).toContain('"turnIndex":0')
    expect(cards).toContain(reviewOutputContract)
    expect(reviewRequestPrompt(cards, card.id)).toContain(`"requestId":"${card.id}"`)
  })
})
