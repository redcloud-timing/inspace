import { z } from 'zod'
import { calendarStampSchema } from './learning-calendar'
import { cardSchema, cardEventSchema, notebookSchema } from './learning-notebook'
import { practicePreferencesSchema } from './practice-options'
import { trainerMaterialSchema, trainerAttemptSchema } from './trainer'
import { companionSourceSchema } from './trainer-companion'

const id = z.string().uuid(), text = z.string(), at = z.string().datetime()
const level = z.enum(['A1', 'A2', 'B1', 'B2', 'C1'])
const speaker = z.enum(['user', 'assistant'])
const analysis = z.object({ translation: text, structure: text, reusablePattern: text,
  expressions: z.array(z.object({ phrase: text, meaning: text })), breakdown: z.array(z.object({ part: text, explanation: text })), examples: z.array(text), tip: text.optional() })
const review = z.object({ topic: text, summary: text, issues: z.array(z.object({ original: text, improved: text, reason: text })),
  vocabulary: z.array(z.object({ term: text, meaning: text, example: text.optional() })), nextPractice: text,
  assessment: z.object({ estimatedCefr: level, scores: z.object({ accuracy: z.number(), vocabulary: z.number(), fluency: z.number(), interaction: z.number() }),
    errorCategories: z.array(z.object({ category: z.enum(['grammar', 'word-choice', 'tense', 'articles', 'prepositions', 'fluency', 'coherence', 'interaction', 'other']), count: z.number() })), weakPoints: z.array(text) }).optional() })
export const conversationSchema = z.object({
  trainerContext: companionSourceSchema.optional(),
  id, status: z.enum(['completed', 'interrupted']), startedAt: at, endedAt: at.optional(), durationSeconds: z.number().nonnegative(),
  topic: text, level: level.optional(), source: z.enum(['chatgpt-web', 'api-direct']).optional(), mode: z.enum(['text', 'voice']).optional(),
  correctionStrength: z.enum(['light', 'normal', 'strict']), summary: text.optional(), estimatedCefr: level.optional(), favoriteWords: z.array(text), hasReview: z.boolean(),
  transcript: z.array(z.object({ messageId: z.string().min(1).max(500), sourceMessageId: text.optional(), speaker, text, receivedAt: at.optional(),
    interrupted: z.boolean().optional(), isSetup: z.boolean().optional(), trainerContext: companionSourceSchema.optional(), calendar: calendarStampSchema })),
  favoriteSentences: z.array(z.object({ sourceMessageId: text, speaker, text, savedAt: at, learningStatus: z.enum(['learning', 'mastered']).optional(), learnedAt: at.optional(), analysis: analysis.optional() })).optional(),
  review: review.optional(), focus: text.optional()
})
export const vocabularySchema = z.object({ id, normalizedTerm: text, term: text, meaning: text.optional(), example: text.optional(),
  familiarity: z.enum(['unfamiliar', 'learning', 'mastered']), firstSavedAt: at, lastSavedAt: at, lastReviewedAt: at.optional(), nextReviewAt: at,
  occurrenceCount: z.number().int().nonnegative(), sessionIds: z.array(id) })
export const transferSchemas = {
  'conversations.json': z.array(conversationSchema),
  'cards.json': z.array(cardSchema),
  'learning-events.json': z.array(cardEventSchema.extend({ calendar: calendarStampSchema, actor: z.enum(['user', 'ai', 'import']), schedulerVersion: z.string().min(1) })),
  'materials.json': z.array(trainerMaterialSchema),
  'attempts.json': z.array(trainerAttemptSchema.extend({ calendar: calendarStampSchema })),
  'state.json': z.object({ vocabulary: z.array(vocabularySchema), practices: notebookSchema.shape.practices }),
  'preferences.json': z.object({ interests: notebookSchema.shape.interests, minutes: notebookSchema.shape.minutes, practice: practicePreferencesSchema })
} as const
export type TransferData = { -readonly [K in keyof typeof transferSchemas]: z.infer<(typeof transferSchemas)[K]> }
export const manifestSchema = z.object({
  format: z.literal('speakhub-learning'), version: z.literal(1), id, createdAt: at,
  producer: z.object({ name: z.literal('SpeakHub'), version: text }), timeZone: text,
  schedulerVersion: z.literal('heuristic-1'),
  files: z.array(z.object({ path: text, bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) })),
  warnings: z.array(text)
}).strict()
export type TransferManifest = z.infer<typeof manifestSchema>
export interface TransferCounts { conversations: number; cards: number; events: number; materials: number; attempts: number }
export interface TransferPreview {
  token: string; fileName: string; createdAt: string; counts: TransferCounts; added: TransferCounts; duplicates: number;
  conflicts: string[]; warnings: string[]; mediaBytes: number
}
export interface TransferApi {
  export: () => Promise<{ path: string; warnings: string[] } | undefined>
  preview: () => Promise<TransferPreview | undefined>
  cancel: (token: string) => Promise<void>
  import: (token: string, usePreferences: boolean) => Promise<{ directory: string; previousDirectory: string; added: TransferCounts; preferences?: z.infer<typeof practicePreferencesSchema> }>
}

/** Reject unrecognized fields recursively, instead of silently stripping another app's data. */
export function parseTransfer<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.parse(input)
  const check = (original: unknown, result: unknown, path: string): void => {
    if (original === null || typeof original !== 'object') return
    for (const key of Object.keys(original)) {
      if (result === null || typeof result !== 'object' || !Object.hasOwn(result, key)) throw new Error(`迁移格式含有未支持的字段：${path}.${key}。请使用支持此格式的版本。`)
      check((original as Record<string, unknown>)[key], (result as Record<string, unknown>)[key], `${path}.${key}`)
    }
  }
  check(input, parsed, '$')
  return parsed
}
