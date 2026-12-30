import { z } from 'zod'
import { bookSourceSchema } from './books'
import { calendarStampSchema } from './learning-calendar'
import type { SessionArchiveDetail, SessionArchiveSummary } from './types'
import { resolvePromptTemplate, type PromptOverrides } from './prompt-templates'
import { studyTraceSchema } from './study-selector'
import { annotationSelectionSchema } from './text-annotation'

export const cardKindSchema = z.enum(['word', 'expression', 'grammar', 'idea'])
export const cardStatusSchema = z.enum(['learning', 'reference', 'paused'])
export const cardRatingSchema = z.enum(['again', 'hint', 'independent', 'remembered'])
export const wordDetailsSchema = z.object({
  phonetic: z.string().max(200).optional(), partOfSpeech: z.string().max(100).optional(),
  englishDefinition: z.string().max(2000).optional(), definitionSource: z.string().max(300).optional(),
  originalSentence: z.string().max(10000).optional(), sentenceTranslation: z.string().max(2000).optional()
})
export const cardContentSchema = z.object({
  title: z.string().trim().min(1).max(500),
  kind: cardKindSchema,
  goal: z.string().max(800),
  explanation: z.string().max(2000),
  personal: z.string().max(1500),
  example: z.string().max(1500),
  examplePinned: z.boolean(),
  question: z.string().max(800)
  , cue: z.string().max(1000).optional(), wordDetails: wordDetailsSchema.optional(),
  annotation: z.string().max(2000).optional(), sourceSelection: annotationSelectionSchema.optional()
})
export type CardContent = z.infer<typeof cardContentSchema>
export const cardSchema = cardContentSchema.extend({
  bookSource: bookSourceSchema.optional(),
  id: z.string().uuid(), createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
  status: cardStatusSchema, nextReviewAt: z.string().datetime(), intervalDays: z.number().min(0).max(180),
  repetitions: z.number().int().nonnegative(), revision: z.number().int().nonnegative(),
  lastRating: cardRatingSchema.optional()
})
export type LearningCard = z.infer<typeof cardSchema>
export type CardRating = z.infer<typeof cardRatingSchema>
export const cardSourceSchema = z.object({ sessionId: z.string().uuid(), turnIndex: z.number().int().nonnegative().optional(), messageId: z.string().min(1).max(500).optional() })
export const materialSourceSchema = z.object({ materialId: z.string().uuid(), sentenceId: z.string().uuid(), title: z.string().max(1000), quote: z.string().max(10000), url: z.string().max(4000).optional(), start: z.number().nonnegative().optional() })
export const createCardSchema = cardContentSchema.partial().extend({
  title: z.string().trim().min(1).max(500), kind: cardKindSchema,
  source: cardSourceSchema.optional(), materialSource: materialSourceSchema.optional(), status: cardStatusSchema.optional()
})
export type CreateCardInput = z.infer<typeof createCardSchema>
export const editCardSchema = cardContentSchema.extend({ status: cardStatusSchema, revision: z.number().int().nonnegative() })
export type EditCardInput = z.infer<typeof editCardSchema>
export const cardPracticeSchema = z.object({
  cardIds: z.array(z.string().uuid()).min(1).max(6), minutes: z.union([z.literal(3), z.literal(8), z.literal(15)]),
  theme: z.string().trim().max(500)
})
export type CardPracticeRequest = z.infer<typeof cardPracticeSchema>
export const cardUpdateSchema = z.object({
  cardId: z.string().uuid(), explanation: z.string().max(2000), example: z.string().max(1500),
  question: z.string().max(800), reason: z.string().min(1).max(800),
  observation: z.enum(['not-observed', 'hint', 'independent']),
  evidence: z.object({ turnIndex: z.number().int().nonnegative(), quote: z.string().min(1).max(1500) }).optional()
})
export type CardAIUpdate = z.infer<typeof cardUpdateSchema>
export const cardEventSchema = z.object({
  id: z.string().uuid(), cardId: z.string().uuid(), at: z.string().datetime(),
  type: z.enum(['created', 'marked', 'edited', 'reviewed', 'ai-updated', 'undone', 'deferred', 'study']),
  note: z.string(), snapshot: cardSchema, before: cardSchema.optional(),
  source: cardSourceSchema.optional(), materialSource: materialSourceSchema.optional(), quote: z.string().optional(),
  undone: z.boolean().optional(), sourceKey: z.string().optional()
  , study: studyTraceSchema.optional()
  , calendar: calendarStampSchema.optional(), actor: z.enum(['user', 'ai', 'import']).optional(), schedulerVersion: z.string().optional()
})
export type CardEvent = z.infer<typeof cardEventSchema>
export const notebookSchema = z.object({
  version: z.literal(1), cards: z.array(cardSchema), events: z.array(cardEventSchema),
  interests: z.string().max(2000), minutes: z.union([z.literal(3), z.literal(8), z.literal(15)]),
  practices: z.array(z.object({ sessionId: z.string().uuid(), cards: z.array(cardSchema).max(6), applied: z.array(z.string().uuid()) }))
})
export type NotebookData = z.infer<typeof notebookSchema>
export interface LearningDay {
  date: string; sessions: SessionArchiveSummary[]; events: CardEvent[]
}
export interface LearningNotebookView {
  cards: LearningCard[]; events: CardEvent[];
  days: Array<{ date: string; conversations: number; marks: number; reviews: number }>;
  interests: string; minutes: 3 | 8 | 15; warnings: string[]
}
export function localDateKey(value: string | Date): string {
  const date = new Date(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
export function learningTurns(detail: Pick<SessionArchiveDetail, 'transcript' | 'source'>): SessionArchiveDetail['transcript'] {
  const hasFlags = detail.transcript.some(turn => turn.isSetup !== undefined)
  // Older web archives did not retain isSetup; their first user turn is the startup prompt.
  const legacySetup = !hasFlags && detail.source === 'chatgpt-web' ? detail.transcript.findIndex(turn => turn.speaker === 'user') : -1
  return detail.transcript.filter((turn, index) => !turn.isSetup && index !== legacySetup)
}
export function scheduledCard(card: LearningCard, rating: CardRating, now: Date): LearningCard {
  const intervalDays = rating === 'remembered'
    ? [1, 3, 7, 14, 30, 60, 120, 180].find(days => days > card.intervalDays) ?? 180
    : rating === 'again' ? 0 : rating === 'hint' ? 1 : Math.min(180, Math.max(3, Math.round(card.intervalDays * 2)))
  // Again means a short retry, never an endless immediate loop.
  const delay = intervalDays ? intervalDays * 86_400_000 : 10 * 60_000
  return { ...card, intervalDays, repetitions: card.repetitions + 1, lastRating: rating, nextReviewAt: new Date(now.getTime() + delay).toISOString() }
}
export function planCards(cards: LearningCard[], minutes: number, now: Date, theme = ''): LearningCard[] {
  const terms = theme.toLocaleLowerCase().split(/[\s,，、;；]+/).filter(Boolean)
  const affinity = (card: LearningCard) => terms.filter(term => `${card.title} ${card.personal} ${card.goal}`.toLocaleLowerCase().includes(term)).length
  return cards.filter(card => card.status === 'learning' && card.nextReviewAt <= now.toISOString())
    .sort((a, b) => affinity(b) - affinity(a) || a.nextReviewAt.localeCompare(b.nextReviewAt) || a.createdAt.localeCompare(b.createdAt))
    .slice(0, minutes === 3 ? 1 : minutes === 8 ? 3 : 6)
}
export function cardPracticePrompt(cards: LearningCard[], request: CardPracticeRequest, interests: string, overrides: PromptOverrides = {}): string {
  const variables: Record<string, string> = { minutes: String(request.minutes), theme: request.theme || '从卡片相关的生活场景中选择' }
  return [
    resolvePromptTemplate('cards.general', overrides),
    resolvePromptTemplate('cards.pacing', overrides).replace(/\{\{(minutes|theme)\}\}/g, (_, key: string) => variables[key]),
    resolvePromptTemplate('cards.hints', overrides), resolvePromptTemplate('cards.practice', overrides),
    resolvePromptTemplate('cards.finish', overrides), resolvePromptTemplate('cards.materialRules', overrides),
    JSON.stringify({ interests, cards: cards.map(({ id, title, kind, goal, explanation, personal, example, question, wordDetails, annotation }) => ({ id, title, kind, goal, explanation, personal, example, question, wordDetails, annotation })) })
  ].join('\n\n')
}
