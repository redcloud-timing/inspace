import { z } from 'zod'
import { calendarStampSchema } from './learning-calendar'
import type { TrainerNetworkSettings, TrainerTaskProgress } from './trainer-task'

export const trainerModeSchema = z.enum(['blind', 'listen', 'shadow', 'flow'])
export type TrainerMode = z.infer<typeof trainerModeSchema>
export const trainerSentenceSchema = z.object({
  id: z.string().uuid(), text: z.string().trim().min(1).max(10000),
  start: z.number().nonnegative().optional(), end: z.number().nonnegative().optional(),
  timing: z.enum(['aligned', 'recognized', 'estimated']).optional(), needsReview: z.boolean().optional(),
  words: z.array(z.object({ w: z.string(), t: z.number().nonnegative(), d: z.number().nonnegative() })).optional(),
  // A playable chunk may be only part of one natural sentence. These fields let
  // the renderer keep the whole sentence as the training unit.
  sentenceIndex: z.number().int().nonnegative().optional(),
  sentencePart: z.number().int().positive().optional(),
  sentencePartCount: z.number().int().positive().optional(),
}).refine(s => s.start === undefined ? s.end === undefined : s.end !== undefined && s.end > s.start, '句子时间范围无效')
  .superRefine((s, ctx) => {
    if ((s.sentencePart !== undefined || s.sentencePartCount !== undefined)
        && (s.sentencePart === undefined || s.sentencePartCount === undefined || s.sentencePart > s.sentencePartCount)) {
      ctx.addIssue({ code: 'custom', message: '自然句分段信息无效' })
    }
    if (!s.timing) return // Legacy archives may contain estimated or absent word times.
    if (s.start === undefined || s.end === undefined || !s.words?.length || s.words.map(w => w.w).join(' ') !== s.text) {
      ctx.addIssue({ code: 'custom', message: '词时间与片段原文不一致' }); return
    }
    if (s.words.some((w, i) => w.d <= 0 || w.t < s.start! - .005 || w.t + w.d > s.end! + .005 || (i > 0 && w.t < s.words![i-1].t + s.words![i-1].d - .005)))
      ctx.addIssue({ code: 'custom', message: '词时间超出范围或发生重叠' })
  })
export const trainerProgressSchema = z.object({ index: z.number().int().nonnegative(), mode: trainerModeSchema, rate: z.number().min(0.5).max(2), accent: z.enum(['en-US', 'en-GB']), voice: z.string().max(100), loop: z.boolean() })
export const trainerMaterialSchema = z.object({
  id: z.string().uuid(), title: z.string().trim().min(1).max(1000), kind: z.enum(['video', 'text', 'document']),
  url: z.string().max(4000).optional(), audio: z.string().regex(/^[a-zA-Z0-9_.-]+\.mp3$/).optional(),
  source: z.string().max(80).optional(), vocals: z.boolean().nullable().optional(), offset: z.number().nonnegative().default(0),
  segmentationVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  sentences: z.array(trainerSentenceSchema).min(1).max(20000), progress: trainerProgressSchema,
  createdAt: z.string().datetime(), updatedAt: z.string().datetime()
})
export type TrainerMaterial = z.infer<typeof trainerMaterialSchema>
export const assessmentSchema = z.object({
  ok: z.boolean(), recognized: z.string().optional(),
  scores: z.record(z.string(), z.number().nullable()).optional(),
  words: z.array(z.object({ word: z.string(), accuracy: z.number().nullable(), error: z.string(), phonemes: z.array(z.object({ p: z.string(), score: z.number() })) })).optional()
})
export type TrainerAssessment = z.infer<typeof assessmentSchema>
export const trainerAttemptSchema = z.object({
  id: z.string().uuid(), materialId: z.string().uuid(), sentenceId: z.string().uuid(), at: z.string().datetime(),
  mode: z.enum(['blind', 'shadow']), engine: z.enum(['dictation', 'whisper', 'azure']),
  text: z.string().max(10000), score: z.number().min(0).max(100), assessment: assessmentSchema.optional()
  , calendar: calendarStampSchema.optional()
})
export type TrainerAttempt = z.infer<typeof trainerAttemptSchema>
export interface TrainerLibrary { materials: TrainerMaterial[]; attempts: TrainerAttempt[] }
export interface TrainerHealth { ok: boolean; azure: boolean; region: string; ffmpeg: boolean; demucs: boolean; whisper: boolean }
export interface TrainerApi {
  networkSettings: () => Promise<TrainerNetworkSettings>
  saveNetworkSettings: (input: TrainerNetworkSettings) => Promise<TrainerNetworkSettings>
  taskProgress: () => Promise<TrainerTaskProgress | undefined>
  list: () => Promise<TrainerLibrary>
  importLocalMedia: (input: { start?: number; end?: number; vocals: boolean }) => Promise<TrainerMaterial | undefined>
  importVideo: (input: { url: string; start?: number; end?: number; vocals: boolean }) => Promise<TrainerMaterial>
  realign: (id: string) => Promise<TrainerMaterial>
  importText: (text: string, title: string) => Promise<TrainerMaterial>
  importDocument: () => Promise<TrainerMaterial | undefined>
  progress: (id: string, progress: TrainerMaterial['progress']) => Promise<void>
  remove: (id: string) => Promise<void>
  attempt: (input: Omit<TrainerAttempt, 'id' | 'at'>) => Promise<TrainerAttempt>
  favorite: (id: string, sentenceId: string, term?: string) => Promise<void>
  health: () => Promise<TrainerHealth>
  cancel: () => Promise<void>
  media: (id: string) => Promise<string>
  tts: (text: string, accent: string, voice: string) => Promise<{ audio_b64: string; mime: string; marks: Array<{ w: string; t: number; d: number }> }>
  voices: () => Promise<Record<string, Array<{ id: string; label: string }>>>
  segment: (text: string, answer: string) => Promise<string[]>
  ipa: (word: string) => Promise<string>
  record: (input: { audio: Uint8Array; mime: string; reference: string; accent: string; engine: 'whisper' | 'azure' }) => Promise<{ text: string; assessment?: TrainerAssessment }>
  configureAzure: (key: string, region: string) => Promise<void>
  importCookies: (url?: string) => Promise<boolean>
  videoLoginState: (url: string) => Promise<import('./video-login').VideoLoginState | undefined>
  beginVideoLogin: (url: string) => Promise<import('./video-login').VideoLoginState>
  completeVideoLogin: (url: string) => Promise<import('./video-login').VideoLoginState>
  cancelVideoLogin: () => Promise<void>
  clearVideoLogin: (url: string) => Promise<import('./video-login').VideoLoginState | undefined>
}
export interface TrainerSentenceGroup {
  /** Natural sentence ordinal, or the chunk index for legacy materials. */
  index: number
  /** Inclusive chunk positions in the material. */
  first: number
  last: number
  chunks: TrainerMaterial['sentences']
  text: string
}
/**
 * Group adjacent playable chunks into the natural sentences learners train.
 * Legacy materials without sentence identity keep one sentence per chunk.
 */
export function trainerSentenceGroups(sentences: TrainerMaterial['sentences']): TrainerSentenceGroup[] {
  const groups: TrainerSentenceGroup[] = []
  let cursor = 0
  while (cursor < sentences.length) {
    const first = cursor
    let last = first
    const sentenceIndex = sentences[first].sentenceIndex
    if (sentenceIndex !== undefined) {
      while (last + 1 < sentences.length && sentences[last + 1].sentenceIndex === sentenceIndex) last++
    }
    const chunks = sentences.slice(first, last + 1)
    groups.push({ index: sentenceIndex ?? first, first, last, chunks, text: chunks.map(s => s.text).join(' ') })
    cursor = last + 1
  }
  return groups
}
export function trainerSentenceGroupAt(sentences: TrainerMaterial['sentences'], index: number): TrainerSentenceGroup {
  const groups = trainerSentenceGroups(sentences)
  return groups.find(g => index >= g.first && index <= g.last) ?? groups[0]
}
export function trainerSentenceNumber(sentences: TrainerMaterial['sentences'], index: number): number {
  const groups = trainerSentenceGroups(sentences)
  return Math.max(0, groups.findIndex(g => index >= g.first && index <= g.last)) + 1
}
/**
 * Keep a short tail after the measured sentence end even when the next sentence
 * starts immediately. Word timestamps stop before the final word's audible
 * release, so a small overlap is safer than clipping the last word.
 */
export function trainerPlaybackRange(sentences: TrainerMaterial['sentences'], index: number, flow = false) {
  const group = flow ? undefined : trainerSentenceGroupAt(sentences, index)
  const first = flow ? 0 : group!.first, last = flow ? sentences.length - 1 : group!.last
  const start = sentences[first].start ?? 0, end = sentences[last].end ?? Infinity
  const previous = sentences[first - 1]?.end
  return {
    start: Math.max(0, start - (previous === undefined ? .12 : Math.max(0, Math.min(.12, (start - previous) / 2)))),
    end: end + .3
  }
}
export function splitTrainerText(text: string): string[] {
  return text.replace(/\r/g, '').split(/\n+/).flatMap(line => line.match(/[^.!?]+(?:[.!?]+["'”’)]*(?=\s|$)|$)/g) ?? [line]).map(s => s.trim()).filter(Boolean)
}
export const trainerWords = (text: string) => text.toLowerCase().replace(/[’]/g, "'").match(/[a-z]+(?:'[a-z]+)*/g) ?? []
export interface WordMatch { expected?: string; actual?: string; kind: 'correct' | 'wrong' | 'missing' | 'extra' }
export function compareTrainerWords(expected: string, actual: string): { score: number; words: WordMatch[] } {
  const a = trainerWords(expected), b = trainerWords(actual)
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = 0; i <= a.length; i++) dp[i][0] = i
  for (let j = 0; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1])
  const words: WordMatch[] = []; let i = a.length, j = b.length
  while (i || j) {
    if (i && j && (a[i - 1] === b[j - 1] || dp[i][j] === dp[i - 1][j - 1] + 1)) { words.push({ expected: a[i - 1], actual: b[j - 1], kind: a[i - 1] === b[j - 1] ? 'correct' : 'wrong' }); i--; j-- }
    else if (i && dp[i][j] === dp[i - 1][j] + 1) { words.push({ expected: a[--i], kind: 'missing' }) }
    else { words.push({ actual: b[--j], kind: 'extra' }) }
  }
  return { score: a.length ? Math.max(0, Math.round(100 * (1 - dp[a.length][b.length] / a.length))) : 0, words: words.reverse() }
}
