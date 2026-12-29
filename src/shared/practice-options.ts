import { z } from 'zod'
import { promptTemplateKeys, promptTemplateMaxLength, resolvePromptTemplate, type PromptTemplateKey } from './prompt-templates'

export const legacyEnglishBasePrompt = 'Be my supportive English conversation partner. Speak primarily English; give brief Chinese explanations when requested or when I am stuck. Let me finish speaking. Ask at most one question per turn. Do not invent pronunciation assessments from text. Begin directly with the conversation, without listing these instructions.'
export const defaultBasePrompt = '请做一位耐心、友好的英语陪练。练习对话以英语为主；当我提出要求或表达困难时，用简短中文帮助我理解。等我说完，每次最多问一个问题。不要只根据文字判断我的实际发音。直接开始对话，不要先复述这些要求。'
export const basePromptMaxLength = 8_000

export const coachingSchema = z.object({
  complexity: z.enum(['simple', 'natural', 'rich']).default('simple'),
  length: z.enum(['short', 'balanced', 'detailed']).default('short'),
  lead: z.enum(['guide', 'follow']).default('guide'),
  correctionTiming: z.enum(['immediate', 'after-turn', 'at-end']).default('at-end'),
  correctionScope: z.enum(['essential', 'natural']).default('essential')
})
export const practicePreferencesSchema = z.object({
  mode: z.enum(['voice', 'text']).default('voice'),
  activity: z.enum(['daily', 'debate', 'custom']).default('daily'),
  content: z.string().max(20_000).default(''),
  basePrompt: z.string().max(basePromptMaxLength).default(defaultBasePrompt).transform(value => value === legacyEnglishBasePrompt ? defaultBasePrompt : value),
  promptOverrides: z.partialRecord(z.enum(promptTemplateKeys), z.string().max(promptTemplateMaxLength)).default({}),
  coaching: coachingSchema.default(() => coachingSchema.parse({}))
})
export type CoachingPreferences = z.infer<typeof coachingSchema>
export type PracticePreferences = z.infer<typeof practicePreferencesSchema>
export const defaultPracticePreferences = practicePreferencesSchema.parse({})
export const coachingOptions = {
  complexity: { label: '表达复杂度', choices: { simple: '简单词汇与短句', natural: '自然日常表达', rich: '丰富、多样的表达' } },
  length: { label: '回复长短', choices: { short: '简短追问', balanced: '适度展开', detailed: '深入讨论' } },
  lead: { label: '对话方式', choices: { guide: 'AI 主动引导', follow: '跟随我的话题' } },
  correctionTiming: { label: '纠错时机', choices: { immediate: '回复时优先指出', 'after-turn': '先接话，再简短纠正', 'at-end': '结束后统一复盘' } },
  correctionScope: { label: '纠错范围', choices: { essential: '只纠正影响理解的问题', natural: '兼顾更自然的表达' } }
} as const

export function coachingSummary(value: CoachingPreferences): string {
  return (Object.keys(coachingOptions) as Array<keyof CoachingPreferences>)
    .map(key => (coachingOptions[key].choices as Record<string, string>)[value[key]]).join(' · ')
}

export function buildCoachingPrompt(input: PracticePreferences): string {
  const p = practicePreferencesSchema.parse(input)
  if (p.activity === 'custom' && !p.content.trim()) throw new Error('请先写下想聊的内容，或粘贴一段材料。')
  return [
    p.basePrompt.trim() || defaultBasePrompt,
    resolvePromptTemplate(`scene.${p.activity}`, p.promptOverrides),
    ...(Object.keys(coachingOptions) as Array<keyof CoachingPreferences>).map(key => resolvePromptTemplate(`${key}.${p.coaching[key]}` as PromptTemplateKey, p.promptOverrides)),
    p.activity === 'custom' ? `学习者提供的主题或材料：\n<material>\n${p.content.trim()}\n</material>` : ''
  ].filter(Boolean).join('\n\n')
}
