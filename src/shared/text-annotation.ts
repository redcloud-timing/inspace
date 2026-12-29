import { z } from 'zod'

export const annotationSourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session'), sessionId: z.string().uuid(), messageId: z.string().min(1).max(2000) }),
  z.object({ type: z.literal('material'), materialId: z.string().uuid(), sentenceId: z.string().uuid() })
])
export type AnnotationSource = z.infer<typeof annotationSourceSchema>
export const annotationSelectionSchema = z.object({ words: z.array(z.number().int().nonnegative()).min(1).max(500) })
export const captureAnnotationSchema = z.object({
  source: annotationSourceSchema, sourceText: z.string().min(1).max(100000),
  words: annotationSelectionSchema.shape.words, wholeSentence: z.boolean().default(false),
  annotation: z.string().trim().max(2000).default('')
})
export type CaptureAnnotation = z.infer<typeof captureAnnotationSchema>

export function annotationWords(text: string): Array<{ text: string; start: number; end: number }> {
  return [...text.matchAll(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)].map(m => ({ text: m[0], start: m.index!, end: m.index! + m[0].length }))
}

/** Sentence boundaries are for selection, not grammatical or subtitle resegmentation. */
export function annotationSentences(text: string): Array<{ text: string; start: number; end: number; words: number[] }> {
  const words = annotationWords(text)
  return [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text)].map(s => ({
    text: s.segment.trim(), start: s.index, end: s.index + s.segment.length,
    words: words.flatMap((w, i) => w.start >= s.index && w.start < s.index + s.segment.length ? [i] : [])
  })).filter(s => s.words.length > 0)
}

export function selectedAnnotation(text: string, selected: number[], wholeSentence = false) {
  const all = annotationWords(text), indices = [...new Set(selected)].sort((a, b) => a - b)
  if (!indices.length || indices.some(i => !Number.isInteger(i) || i < 0 || i >= all.length)) throw new Error('请重新选择原文中的词句。')
  const sentences = annotationSentences(text)
  const complete = sentences.find(s => s.words.length === indices.length && s.words.every((i, n) => i === indices[n]))
  if (wholeSentence && !complete) throw new Error('整句选择已变化，请重新选择。')
  const first = all[indices[0]], last = all[indices.at(-1)!]
  const start = sentences.find(s => first.start >= s.start && first.start < s.end)?.start ?? first.start
  const end = sentences.find(s => last.start >= s.start && last.start < s.end)?.end ?? last.end
  const rawQuote = text.slice(start, end), quote = rawQuote.trim()
  if (quote.length > 10000) throw new Error('所选内容的上下文过长，请分句收藏。')
  let title = wholeSentence ? complete!.text : ''
  if (!wholeSentence) {
    let groupStart = first.start
    const groups: string[] = []
    indices.forEach((i, n) => {
      if (n === indices.length - 1 || indices[n + 1] !== i + 1) {
        groups.push(text.slice(groupStart, all[i].end))
        if (n < indices.length - 1) groupStart = all[indices[n + 1]].start
      }
    })
    title = groups.join(' … ')
  }
  if (title.length > 500) throw new Error('收藏内容请控制在 500 字以内，可以缩小选择范围。')
  const offset = all.findIndex(w => w.start >= start)
  return { title, quote, words: indices.map(i => i - offset), kind: wholeSentence || indices.length > 1 ? 'expression' as const : 'word' as const }
}
