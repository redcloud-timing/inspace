import { describe, expect, it } from 'vitest'
import { annotationSentences, annotationWords, selectedAnnotation } from './text-annotation'

describe('source-bound word and sentence selection', () => {
  it('keeps punctuation in whole sentences and locates selected words within the exact sentence', () => {
    const text = 'Hello! Turn down the heat, then wait.'
    const sentence = annotationSentences(text)[1]
    expect(selectedAnnotation(text, [1, 2, 3, 4])).toEqual({ title: 'Turn down the heat', quote: 'Turn down the heat, then wait.', words: [0, 1, 2, 3], kind: 'expression' })
    expect(selectedAnnotation(text, sentence.words, true).title).toBe('Turn down the heat, then wait.')
    expect(() => selectedAnnotation(text, [1, 2], true)).toThrow('整句')
  })
  it('keeps nonadjacent words in source order and never invents a continuous quotation', () => {
    expect(selectedAnnotation('Take your shoes off.', [3, 0, 0])).toEqual({ title: 'Take … off', quote: 'Take your shoes off.', words: [0, 3], kind: 'expression' })
    expect(selectedAnnotation('Can you turn it down?', [2, 4]).title).toBe('turn … down')
  })
  it('distinguishes a single word from an explicitly selected one-word sentence', () => {
    expect(selectedAnnotation('Hello.', [0]).kind).toBe('word')
    expect(selectedAnnotation('Hello.', [0], true)).toMatchObject({ title: 'Hello.', kind: 'expression' })
    expect(annotationWords("Don't turn-down café 2nd.").map(w => w.text)).toEqual(["Don't", 'turn-down', 'café', '2nd'])
  })
  it('rejects empty, out-of-range, fractional, forged whole-sentence and overlong selections', () => {
    for (const words of [[], [5], [-1], [.5]]) expect(() => selectedAnnotation('Hello.', words)).toThrow()
    expect(() => selectedAnnotation('Take it off.', [0, 2], true)).toThrow('整句')
    expect(() => selectedAnnotation('long '.repeat(150), Array.from({ length: 150 }, (_, i) => i))).toThrow('500')
  })
})
