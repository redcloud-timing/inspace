import { describe, expect, it } from 'vitest'
import { basePromptMaxLength, buildCoachingPrompt, coachingOptions, defaultBasePrompt, defaultPracticePreferences, legacyEnglishBasePrompt, practicePreferencesSchema, type CoachingPreferences } from './practice-options'
import { defaultPromptTemplates, promptTemplateKeys, promptTemplateMaxLength, type PromptOverrides } from './prompt-templates'
import { parsePracticeProfile } from '../main/practice-profile'

describe('web practice coaching', () => {
  it('uses Chinese defaults, migrates the old built-in English text, and preserves user edits', () => {
    expect(defaultBasePrompt).toContain('英语陪练')
    for (const value of Object.values(defaultPromptTemplates)) expect(value).toMatch(/[\u3400-\u9fff]/)
    expect(practicePreferencesSchema.parse({ basePrompt: legacyEnglishBasePrompt }).basePrompt).toBe(defaultBasePrompt)
    expect(practicePreferencesSchema.parse({ basePrompt: 'My own English instructions' }).basePrompt).toBe('My own English instructions')
  })

  it('routes every scene and coaching option to its own editable template', () => {
    const promptOverrides = Object.fromEntries(promptTemplateKeys.map(key => [key, `自定义-${key}-要求`])) as PromptOverrides
    for (const activity of ['daily', 'debate', 'custom'] as const) {
      const prompt = buildCoachingPrompt({ ...defaultPracticePreferences, activity, content: 'My material', promptOverrides })
      expect(prompt).toContain(`自定义-scene.${activity}-要求`)
      for (const other of ['daily', 'debate', 'custom']) if (other !== activity) expect(prompt).not.toContain(`自定义-scene.${other}-要求`)
      expect(prompt).not.toContain('自定义-review.')
    }
    for (const [dimension, option] of Object.entries(coachingOptions)) {
      for (const choice of Object.keys(option.choices)) {
        const coaching = { ...defaultPracticePreferences.coaching, [dimension]: choice } as CoachingPreferences
        const prompt = buildCoachingPrompt({ ...defaultPracticePreferences, coaching, promptOverrides })
        expect(prompt).toContain(`自定义-${dimension}.${choice}-要求`)
        for (const other of Object.keys(option.choices)) if (other !== choice) expect(prompt).not.toContain(`自定义-${dimension}.${other}-要求`)
      }
    }
    expect(buildCoachingPrompt({ ...defaultPracticePreferences, promptOverrides: { 'scene.daily': '  ' } })).toContain(defaultPromptTemplates['scene.daily'])
    expect(() => practicePreferencesSchema.parse({ promptOverrides: { 'scene.daily': 'a'.repeat(promptTemplateMaxLength + 1) } })).toThrow()
    expect(() => practicePreferencesSchema.parse({ promptOverrides: { unknown: 'typo' } })).toThrow()
  })
  it('uses the saved base prompt for every activity and restores defaults for older or blank settings', () => {
    expect(practicePreferencesSchema.parse({ mode: 'text' }).basePrompt).toBe(defaultBasePrompt)
    for (const activity of ['daily', 'debate', 'custom'] as const) {
      const prompt = buildCoachingPrompt({ ...defaultPracticePreferences, activity, content: 'Discuss gardening.', basePrompt: '请扮演耐心的英语老师。\n先听我说完。' })
      expect(prompt.startsWith('请扮演耐心的英语老师。\n先听我说完。')).toBe(true)
      expect(prompt).not.toContain(defaultBasePrompt)
      expect(prompt).toContain('对话过程中先不纠错')
    }
    expect(buildCoachingPrompt({ ...defaultPracticePreferences, basePrompt: ' \n ' }).startsWith(defaultBasePrompt)).toBe(true)
    expect(() => practicePreferencesSchema.parse({ basePrompt: 'x'.repeat(basePromptMaxLength + 1) })).toThrow()
  })

  it('keeps the largest allowed material and base prompt within the actual startup contract', () => {
    const promptOverrides = Object.fromEntries(promptTemplateKeys.map(key => [key, '长'.repeat(promptTemplateMaxLength)])) as PromptOverrides
    const prompt = buildCoachingPrompt({ ...defaultPracticePreferences, activity: 'custom', content: 'm'.repeat(20_000), basePrompt: 'p'.repeat(basePromptMaxLength), promptOverrides })
    const profile = parsePracticeProfile({ topic: '自由闲聊', correctionStrength: 'normal', source: 'chatgpt-web', mode: 'text', prompt })
    expect(profile.prompt).toBe(prompt)
  })

  it('makes presets start without preparation and excludes unrelated saved material', () => {
    const daily = buildCoachingPrompt({ ...defaultPracticePreferences, content: 'Private article draft' })
    expect(daily).toContain('不要让我先选话题')
    expect(daily).toContain('对话过程中先不纠错')
    expect(daily).not.toContain('Private article draft')
    expect(buildCoachingPrompt({ ...defaultPracticePreferences, activity: 'debate' })).toContain('让我选一边，你站在另一边')
  })
  it('passes material intact and applies all five independent preferences', () => {
    const p = { ...defaultPracticePreferences, activity: 'custom' as const, content: 'Discuss this article:\nA < B & "C"', coaching: { complexity: 'rich' as const, length: 'detailed' as const, lead: 'follow' as const, correctionTiming: 'after-turn' as const, correctionScope: 'natural' as const } }
    const prompt = buildCoachingPrompt(p)
    for (const text of [p.content, '更丰富、准确', '深入讨论', '跟随我的想法', '先回应我想表达', '更自然的表达']) expect(prompt).toContain(text)
    expect(prompt).not.toContain('CEFR')
  })
  it('rejects blank custom practice and oversized or invalid input', () => {
    expect(() => buildCoachingPrompt({ ...defaultPracticePreferences, activity: 'custom', content: '  ' })).toThrow()
    expect(() => practicePreferencesSchema.parse({ content: 'x'.repeat(20_001) })).toThrow()
    expect(() => practicePreferencesSchema.parse({ coaching: { lead: 'exam' } })).toThrow()
  })
})
