import { createHash } from 'node:crypto'
import { captureAnnotationSchema, selectedAnnotation, type AnnotationSource } from '../shared/text-annotation'
import { learningTurns, type CreateCardInput } from '../shared/learning-notebook'
import type { LearningNotebook } from './learning-notebook'
import type { SpeakSubStore } from './store'
import type { TrainerStore } from './trainer-store'
import { trainerSentenceGroups } from '../shared/trainer'

export interface AnnotationOriginal {
  text: string
  source?: CreateCardInput['source']
  materialSource?: CreateCardInput['materialSource']
}

/** The renderer supplies positions; the main process derives all saved text and provenance. */
export function captureTextAnnotation(input: unknown, notebook: LearningNotebook, resolve: (source: AnnotationSource) => AnnotationOriginal) {
  const request = captureAnnotationSchema.parse(input), original = resolve(request.source)
  if (original.text !== request.sourceText) throw new Error('原文已更新，请重新选择后保存。')
  const selection = selectedAnnotation(original.text, request.words, request.wholeSentence)
  const identity = original.source ? { type: 'session', sessionId: original.source.sessionId, messageId: original.source.messageId }
    : { type: 'material', materialId: original.materialSource?.materialId, sentenceId: original.materialSource?.sentenceId }
  const digest = createHash('sha256').update(JSON.stringify([identity, original.text, [...new Set(request.words)].sort((a, b) => a - b), request.wholeSentence])).digest('hex')
  return notebook.captureAnnotation({
    title: selection.title, kind: selection.kind, annotation: request.annotation,
    sourceSelection: { words: selection.words }, wordDetails: { originalSentence: selection.quote },
    example: selection.quote.slice(0, 1500), examplePinned: true, source: original.source,
    materialSource: original.materialSource ? { ...original.materialSource, quote: selection.quote } : undefined
  }, `annotation:${digest}`)
}

export function saveTextAnnotation(input: unknown, store: SpeakSubStore, trainer: TrainerStore, activeSessionId?: string) {
  return captureTextAnnotation(input, store.notebook, source => {
    if (source.type === 'material') {
      const material = trainer.get(source.materialId), sentence = material.sentences.find(s => s.id === source.sentenceId)
      if (!sentence) throw new Error('来源句子不存在，请重新选择。')
      const group = trainerSentenceGroups(material.sentences).find(g => g.chunks.some(c => c.id === sentence.id))
      const text = group?.text ?? sentence.text, anchor = group?.chunks[0] ?? sentence
      return { text, materialSource: { materialId: material.id, sentenceId: anchor.id, title: material.title, quote: text, url: material.url, start: anchor.start === undefined ? undefined : material.offset + anchor.start } }
    }
    if (activeSessionId === source.sessionId) {
      const turn = store.eventsForSession(source.sessionId).find(t => t.id === source.messageId || t.sourceMessageId === source.messageId)
      if (!turn || turn.isSetup || turn.status !== 'complete') throw new Error('请等待这条对话完成后再添加批注。')
      return { text: turn.text, source: { sessionId: source.sessionId, messageId: turn.id } }
    }
    const turn = learningTurns(store.getSessionDetail(source.sessionId)).find(t => t.messageId === source.messageId || t.sourceMessageId === source.messageId)
    if (!turn) throw new Error('来源对话不存在，请重新选择。')
    return { text: turn.text, source: { sessionId: source.sessionId, messageId: turn.messageId } }
  })
}
