import { z } from 'zod'
import { trainerModeSchema, trainerSentenceGroups, type TrainerMaterial, type TrainerMode } from './trainer'
import { resolvePromptTemplate, type PromptOverrides } from './prompt-templates'

export const companionSourceSchema = z.object({
  materialId: z.string().uuid(), sentenceId: z.string().uuid(), mode: trainerModeSchema,
  title: z.string().min(1).max(1000), index: z.number().int().nonnegative(),
  quote: z.string().min(1).max(10000), url: z.string().max(4000).optional(), start: z.number().nonnegative().optional()
})
export type CompanionSource = z.infer<typeof companionSourceSchema>
export const companionRequestSchema = z.object({ materialId: z.string().uuid(), sentenceId: z.string().uuid(), mode: trainerModeSchema })
export const companionContextSchema = z.object({ sessionId: z.string().uuid(), materialId: z.string().uuid(), sentenceId: z.string().uuid() })
export type CompanionRequest = z.infer<typeof companionRequestSchema>
/** Zero-based inclusive bounds of the latest supplied block, not a claim about model recall. */
export interface CompanionCoverage { first: number; last: number; total: number }
export interface CompanionState { sessionId: string; source: CompanionSource; coverage?: CompanionCoverage; paused: boolean; busy: boolean; voiceReady: boolean; warning?: string }
export const companionModeLabels: Record<TrainerMode, string> = { blind: '盲听陪练', listen: '精听陪练', shadow: '跟读陪练', flow: '整篇陪练' }

export const companionPositionRules = '资料中的句子编号固定。current 和 currentText 是开场聚焦位置；后续收到“接下来进行到第 N 句”时，直接按编号切换到已提供全文中的该句，沿用同一场对话和陪练方式。只围绕当前句交流，不自行推进。全文仅供理解语境，不要提前逐句讲解。若未提供某句原文，请明确说明，不要编造。'
export const companionFlowRules = '编号原文仅供学习参考，保留整篇陪练方式。缺少原文时明确说明，不要编造。'

/** Build only from the trusted material store, never accept renderer-supplied article text. */
export function companionMaterial(material: TrainerMaterial, sentenceId: string, mode: TrainerMode, initial: boolean, overrides: PromptOverrides = {}) {
  const groups = trainerSentenceGroups(material.sentences)
  const index = groups.findIndex(group => group.chunks.some(sentence => sentence.id === sentenceId))
  if (index < 0) throw new Error('这句话已不存在，请重新打开材料。')
  const group = groups[index], sentence = group.chunks[0]
  const source = companionSourceSchema.parse({ materialId: material.id, sentenceId: sentence.id, mode, title: material.title, index,
    quote: group.text, url: material.url, start: sentence.start === undefined ? undefined : material.offset + sentence.start })
  const total = groups.length
  const numbered = (i: number) => `[${String(i + 1).padStart(3, '0')}] ${groups[i].text}`
  const first = 0, last = total - 1
  const coverage: CompanionCoverage = { first, last, total }
  const content = groups.map((_, i) => numbered(i))
  const progress = resolvePromptTemplate('video.context', overrides).replaceAll('{{sentence}}', String(index + 1))
  const prompt = initial ? [resolvePromptTemplate('video.start', overrides),
    resolvePromptTemplate('video.general', overrides), resolvePromptTemplate(`video.${mode}`, overrides),
    resolvePromptTemplate('video.opening', overrides), resolvePromptTemplate('video.materialRules', overrides),
    mode === 'flow' ? companionFlowRules : companionPositionRules,
    JSON.stringify({ title: material.title, scope: '完整文章', total, providedRange: [1, total], current: index + 1, currentText: group.text, content }, null, 2)].join('\n\n')
    : [`接下来进行到第 ${index + 1} 句。`, progress, resolvePromptTemplate('video.followup', overrides)].filter((value, i, rows) => rows.indexOf(value) === i).join('\n')
  if (prompt.length > 72_000) throw new Error('材料与提示词超过本次网页发送上限（72,000 字符），没有截断发送。请缩短自定义提示词或导入较短的视频区间后再聊。')
  return { source, prompt, coverage }
}
