import { describe, expect, it } from 'vitest'
import { compareTrainerWords, splitTrainerText, trainerSentenceSchema, trainerPlaybackRange, trainerSentenceGroups } from './trainer'

describe('trainer word alignment and source timing', () => {
  it('aligns an omitted word without shifting every subsequent word', () => {
    const result = compareTrainerWords('I really want to go home.', 'I want to go home')
    expect(result.words.map(w => w.kind)).toEqual(['correct', 'missing', 'correct', 'correct', 'correct', 'correct'])
    expect(result.score).toBe(83)
  })
  it('penalizes extra words and preserves contractions', () => {
    expect(compareTrainerWords("It's nice.", "it’s really nice").words.map(w => w.kind)).toEqual(['correct', 'extra', 'correct'])
    expect(compareTrainerWords('yes', 'no no no').score).toBe(0)
  })
  it('splits paragraphs, retaining punctuation and trailing sentences', () => {
    expect(splitTrainerText('Hello there!\nHow are you? I am fine.\nAnother line')).toEqual(['Hello there!', 'How are you?', 'I am fine.', 'Another line'])
  })
  it('rejects zero length, reversed and partially specified audio intervals', () => {
    const s = { id: '4cb6a233-721d-4c12-b980-80fb884202b5', text: 'hello' }
    expect(trainerSentenceSchema.safeParse({ ...s, start: 2, end: 2 }).success).toBe(false)
    expect(trainerSentenceSchema.safeParse({ ...s, start: 2 }).success).toBe(false)
    expect(trainerSentenceSchema.safeParse({ ...s, start: 2, end: 3 }).success).toBe(true)
  })
  it('keeps a trailing release buffer even before an adjacent sentence and preserves source times', () => {
    const sentences = [{ id: 'a', text: 'First.', start: 0, end: 1 }, { id: 'b', text: 'Second.', start: 1.1, end: 2 }, { id: 'c', text: 'Third.', start: 2.1, end: 3 }]
    expect(trainerPlaybackRange(sentences, 1)).toEqual({ start: 1.05, end: 2.3 })
    expect(trainerPlaybackRange(sentences, 0).start).toBe(0)
    expect(trainerPlaybackRange(sentences, 0, true)).toEqual({ start: 0, end: 3.3 })
    expect(trainerPlaybackRange([{ id: 'x', text: 'First.', start: 0, end: 1 }, { id: 'y', text: 'Second.', start: 1, end: 2 }], 0)).toEqual({ start: 0, end: 1.3 })
    expect(sentences[1].start).toBe(1.1)
  })
  it('rejects aligned text/timing inconsistencies at the storage boundary', () => {
    const s = { id: '4cb6a233-721d-4c12-b980-80fb884202b5', text: 'Hello there.', start: 1, end: 2, timing: 'aligned', words: [{ w: 'Hello', t: 1, d: .4 }, { w: 'there.', t: 1.5, d: .5 }] }
    expect(trainerSentenceSchema.safeParse(s).success).toBe(true)
    expect(trainerSentenceSchema.safeParse({ ...s, text: 'Different text.' }).success).toBe(false)
    expect(trainerSentenceSchema.safeParse({ ...s, words: [{ w: 'Hello', t: 1, d: 1 }, { w: 'there.', t: 1.5, d: .5 }] }).success).toBe(false)
  })
  it('groups playable chunks into one natural sentence and plays the whole sentence', () => {
    const sentences = [
      { id: 'a', text: 'It was long,', start: 1, end: 4, sentenceIndex: 0, sentencePart: 1, sentencePartCount: 2 },
      { id: 'b', text: 'but complete.', start: 4, end: 8, sentenceIndex: 0, sentencePart: 2, sentencePartCount: 2 },
      { id: 'c', text: 'Next sentence.', start: 9, end: 11, sentenceIndex: 1, sentencePart: 1, sentencePartCount: 1 }
    ]
    const groups = trainerSentenceGroups(sentences)
    expect(groups.map(g => [g.first, g.last, g.text])).toEqual([[0, 1, 'It was long, but complete.'], [2, 2, 'Next sentence.']])
    expect(trainerPlaybackRange(sentences, 1)).toEqual({ start: 0.88, end: 8.3 })
    expect(trainerPlaybackRange(sentences, 0, true)).toEqual({ start: 0.88, end: 11.3 })
  })
  it('keeps legacy materials as one sentence per chunk', () => {
    const sentences = [{ id: 'a', text: 'One.', start: 0, end: 1 }, { id: 'b', text: 'Two.', start: 1, end: 2 }]
    expect(trainerSentenceGroups(sentences).map(g => [g.first, g.last])).toEqual([[0, 0], [1, 1]])
  })
  it('validates natural sentence part metadata', () => {
    const s = { id: '4cb6a233-721d-4c12-b980-80fb884202b5', text: 'hello' }
    expect(trainerSentenceSchema.safeParse({ ...s, sentenceIndex: 0, sentencePart: 1, sentencePartCount: 2 }).success).toBe(true)
    expect(trainerSentenceSchema.safeParse({ ...s, sentencePart: 3, sentencePartCount: 2 }).success).toBe(false)
    expect(trainerSentenceSchema.safeParse({ ...s, sentencePart: 1 }).success).toBe(false)
  })
})
