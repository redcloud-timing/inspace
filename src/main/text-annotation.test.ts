import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { captureTextAnnotation, saveTextAnnotation, type AnnotationOriginal } from './text-annotation'
import { LearningNotebook } from './learning-notebook'
import { SpeakSubStore } from './store'
import { TrainerStore } from './trainer-store'
import { parseTransfer, transferSchemas } from '../shared/learning-transfer'

describe('annotation capture and persistence', () => {
  it('resolves active and archived message aliases to one card and refuses streaming/setup/foreign sources', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speakhub-annotation-source-')), store = new SpeakSubStore(directory), trainer = new TrainerStore(join(directory, 'trainer'))
    const session = store.createSession({ topic: '来源核验', correctionStrength: 'light', source: 'chatgpt-web', mode: 'text' })
    const id = randomUUID(), text = 'Take your shoes off.'
    const event = { id, sessionId: session.id, sourceMessageId: 'web-message', speaker: 'assistant' as const, text, status: 'streaming' as const, isSetup: false, receivedAt: new Date().toISOString() }
    store.upsertEvent(event)
    const input = { source: { type: 'session', sessionId: session.id, messageId: 'web-message' }, sourceText: text, words: [0, 3], annotation: '脱下' }
    expect(() => saveTextAnnotation(input, store, trainer, session.id)).toThrow('完成')
    store.upsertEvent({ ...event, status: 'complete', isSetup: true })
    expect(() => saveTextAnnotation(input, store, trainer, session.id)).toThrow()
    store.upsertEvent({ ...event, status: 'complete' })
    const card = saveTextAnnotation(input, store, trainer, session.id)
    store.endSession(session); store.finalizeSession(session.id)
    expect(saveTextAnnotation({ ...input, source: { ...input.source, messageId: id } }, store, trainer).id).toBe(card.id)
    expect(() => saveTextAnnotation({ ...input, source: { ...input.source, messageId: 'foreign' } }, store, trainer)).toThrow('不存在')
    expect(store.notebook.snapshot().cards).toHaveLength(1)
  })
  const sessionId = randomUUID(), materialId = randomUUID(), sentenceId = randomUUID()
  const source = { type: 'session' as const, sessionId, messageId: 'message-1' }
  const sourceText = 'Hello. Take your shoes off.'
  const original: AnnotationOriginal = { text: sourceText, source: { sessionId, messageId: 'stable-message-id' } }
  const request = { source, sourceText, words: [1, 4], annotation: '脱下，动词和副词可以分开。' }
  it('derives discontiguous expressions and trusted provenance, survives restart and transfer parsing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speakhub-annotation-')), notebook = new LearningNotebook(directory)
    const card = captureTextAnnotation(request, notebook, () => original)
    expect(card).toMatchObject({ title: 'Take … off', kind: 'expression', annotation: request.annotation, sourceSelection: { words: [0, 3] }, wordDetails: { originalSentence: 'Take your shoes off.' } })
    expect(notebook.snapshot().events[0].source).toEqual(original.source)
    const snapshot = new LearningNotebook(directory).snapshot()
    expect(parseTransfer(transferSchemas['cards.json'], snapshot.cards)[0]).toEqual(card)
    expect(parseTransfer(transferSchemas['learning-events.json'], snapshot.events)[0].snapshot).toEqual(card)
  })
  it('deduplicates retries and note additions without advancing the review schedule', () => {
    const notebook = new LearningNotebook(mkdtempSync(join(tmpdir(), 'speakhub-annotation-')))
    const card = captureTextAnnotation(request, notebook, () => original)
    expect(captureTextAnnotation(request, notebook, () => original).id).toBe(card.id)
    expect(captureTextAnnotation({ ...request, source: { ...source, messageId: 'another-ui-alias' } }, notebook, () => original).id).toBe(card.id)
    const next = { ...request, annotation: '也可以说 take off your shoes。' }
    captureTextAnnotation(next, notebook, () => original); captureTextAnnotation(next, notebook, () => original)
    const saved = notebook.snapshot().cards[0]
    expect(notebook.snapshot().cards).toHaveLength(1)
    expect(saved.annotation).toBe(`${request.annotation}\n${next.annotation}`)
    expect(saved.repetitions).toBe(0)
    expect(saved.nextReviewAt).toBe(card.nextReviewAt)
    expect(notebook.snapshot().events.filter(e => e.type === 'edited')).toHaveLength(1)
  })
  it('rejects stale text and invalid positions before any archive write', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speakhub-annotation-')), notebook = new LearningNotebook(directory)
    captureTextAnnotation(request, notebook, () => original)
    const before = readFileSync(join(directory, 'learning-notebook.json'), 'utf8')
    expect(() => captureTextAnnotation({ ...request, sourceText: 'forged text' }, notebook, () => original)).toThrow('原文已更新')
    expect(() => captureTextAnnotation({ ...request, words: [100] }, notebook, () => original)).toThrow()
    expect(readFileSync(join(directory, 'learning-notebook.json'), 'utf8')).toBe(before)
  })
  it('uses trusted material time and original quote and clears stale highlight positions after editing', () => {
    const notebook = new LearningNotebook(mkdtempSync(join(tmpdir(), 'speakhub-annotation-')))
    const card = captureTextAnnotation({ ...request, source: { type: 'material', materialId, sentenceId } }, notebook, () => ({ text: sourceText, materialSource: { materialId, sentenceId, title: 'Shoes', quote: sourceText, start: 42, url: 'https://example.com' } }))
    expect(notebook.snapshot().events[0].materialSource).toMatchObject({ start: 42, quote: 'Take your shoes off.' })
    notebook.edit(card.id, { ...card, wordDetails: { originalSentence: 'A changed original.' } })
    expect(notebook.snapshot().cards[0].sourceSelection).toBeUndefined()
    expect(notebook.snapshot().cards[0].annotation).toBe(request.annotation)
  })
  it('annotates words in any playable chunk against the full natural sentence', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speakhub-annotation-group-'))
    const store = new SpeakSubStore(directory), trainer = new TrainerStore(join(directory, 'trainer'))
    const a1 = randomUUID(), a2 = randomUUID()
    const material = trainer.add({ title: 'Long sentence', kind: 'video', offset: 0, audio: 'a.mp3', sentences: [
      { id: a1, text: 'What are you', start: 1, end: 2, sentenceIndex: 0, sentencePart: 1, sentencePartCount: 2 },
      { id: a2, text: 'up to?', start: 2, end: 3, sentenceIndex: 0, sentencePart: 2, sentencePartCount: 2 }
    ] })
    const card = saveTextAnnotation({ source: { type: 'material', materialId: material.id, sentenceId: a1 }, sourceText: 'What are you up to?', words: [3, 4], annotation: '最近在忙什么' }, store, trainer)
    expect(store.notebook.snapshot().events.find(event => event.cardId === card.id)?.materialSource).toMatchObject({ materialId: material.id, sentenceId: a1, quote: 'What are you up to?', start: 1 })
    expect(card.title).toBe('up to')
  })
})
