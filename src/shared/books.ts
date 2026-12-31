import { z } from 'zod'
import type { PracticeStartResult } from './types'

export const bookVoices = ['en-US-AvaNeural', 'en-US-AndrewNeural', 'en-US-EmmaNeural', 'en-US-BrianNeural',
  'en-GB-SoniaNeural', 'en-GB-RyanNeural', 'en-GB-LibbyNeural', 'en-GB-ThomasNeural'] as const
export const bookThemes = ['paper', 'white', 'green', 'night'] as const
export const bookFonts = ['serif', 'sans', 'mono'] as const
export const playbackModes = ['continuous', 'loop'] as const
export const bookAppearanceSchema = z.object({
  theme: z.enum(bookThemes),
  font: z.enum(bookFonts),
  fontSize: z.number().int().min(16).max(34),
  lineHeight: z.number().min(1.4).max(2.4)
})
export type BookAppearance = z.infer<typeof bookAppearanceSchema>
export type BookPlayback = typeof playbackModes[number]
export const defaultBookAppearance: BookAppearance = { theme: 'paper', font: 'serif', fontSize: 22, lineHeight: 1.85 }
export const bookId = z.string().regex(/^[a-f0-9]{64}$/)
const index = z.number().int().nonnegative()
export const positionSchema = z.object({ id: bookId, chapter: index, paragraph: index, offset: index })
export const bookSourceSchema = positionSchema.extend({ title: z.string().max(500), quote: z.string().max(10000) })
export const selectionSchema = positionSchema.extend({ unitEnd: index.optional() })
export const progressSchema = selectionSchema.extend({
  sentence: index.optional(), prefetch: z.boolean().optional(), voice: z.enum(bookVoices), rate: z.number().min(.5).max(2),
  appearance: bookAppearanceSchema.optional(), playback: z.enum(playbackModes).optional()
})
export const manifestSchema = z.object({
  id: bookId, title: z.string().max(300), author: z.string().max(300),
  chapters: z.array(z.object({ title: z.string().max(300), count: index.positive() })).nonempty()
})
export const chapterSchema = z.object({
  paragraphs: z.array(z.string().min(1)).nonempty(),
  sentences: z.array(z.object({ paragraph: index, offset: index, end: index.positive() })).nonempty()
})
export type BookPosition = z.infer<typeof positionSchema>
export type BookProgress = z.infer<typeof progressSchema>
export type BookSource = z.infer<typeof bookSourceSchema>
export type Book = z.infer<typeof manifestSchema> & { progress: BookProgress }
export type BookChapter = z.infer<typeof chapterSchema>
export type BookSentence = BookChapter['sentences'][number]
export interface BookUnit { start: number; end: number; text: string }
export type BookEdit = 'merge' | 'reset' | number
export interface BooksApi {
  list(): Promise<Book[]>
  importEpub(): Promise<Book | undefined>
  chapter(id: string, chapter: number): Promise<BookChapter>
  save(progress: BookProgress): Promise<void>
  remove(id: string): Promise<void>
  edit(at: BookPosition, change: BookEdit): Promise<BookChapter>
  favorite(at: BookPosition, term?: string): Promise<void>
  startVoice(at: BookPosition): Promise<PracticeStartResult>
  talk(sessionId: string, at: BookPosition): Promise<void>
  context(sessionId: string, at: BookPosition): Promise<void>
  audio(sessionId: string, enabled: boolean, temporary?: boolean): Promise<void>
  mute(sessionId: string): Promise<void>
  onVoiceShortcut(listener: (sessionId: string) => void): () => void
}

export function locate(chapter: BookChapter, at: Pick<BookPosition, 'paragraph' | 'offset'>) {
  return chapter.sentences.findIndex(s => s.paragraph === at.paragraph && s.offset <= at.offset && at.offset < s.end)
}
export function sentenceText(chapter: BookChapter, s: BookSentence) {
  return chapter.paragraphs[s.paragraph].slice(s.offset, s.end).trim()
}
export function bookUnit(chapter: BookChapter, start: number, end = start): BookUnit {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= chapter.sentences.length) {
    throw new Error('精读单元超出本章范围，请重新选择句子。')
  }
  return { start, end, text: chapter.sentences.slice(start, end + 1).map(s => sentenceText(chapter, s)).join(' ') }
}

// Split only the audio request. A long literary sentence remains one reading unit.
export function speechChunks(text: string, limit = 1400) {
  const chunks: string[] = []
  while (text.length > limit) {
    const head = text.slice(0, limit)
    let cut = Math.max(head.lastIndexOf('; '), head.lastIndexOf(', '))
    if (cut < limit / 2) cut = head.lastIndexOf(' ')
    cut = cut > 0 ? cut + 1 : limit
    if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--
    chunks.push(text.slice(0, cut).trim())
    text = text.slice(cut).trimStart()
  }
  if (text) chunks.push(text)
  return chunks
}
