import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { companionMaterial } from './trainer-companion'
import type { TrainerMaterial } from './trainer'

function material(count: number, length = 35): TrainerMaterial {
  return { id: randomUUID(), title: 'Numbered material', kind: 'text', offset: 0, createdAt: '', updatedAt: '',
    sentences: Array.from({ length: count }, (_, i) => ({ id: randomUUID(), text: `Sentence ${i + 1}: ${'a'.repeat(length)}.` })),
    progress: { index: 0, mode: 'listen', rate: 1, loop: false, accent: 'en-US', voice: 'en-US-AvaNeural' } }
}
const data = (prompt: string) => JSON.parse(prompt.slice(prompt.lastIndexOf('\n{\n') + 1)) as { scope: string; total: number; current: number; currentText: string; content: string[]; providedRange: number[] }

describe('numbered companion material delivery', () => {
  it('sends a complete short article once and only a progress message on subsequent moves', () => {
    const m = material(20), initial = companionMaterial(m, m.sentences[0].id, 'listen', true)
    expect(data(initial.prompt).content).toHaveLength(20)
    const next = companionMaterial(m, m.sentences[18].id, 'listen', false)
    expect(next.prompt).toContain('接下来进行到第 19 句')
    expect(next.prompt).not.toContain(m.sentences[18].text)
    expect(next.coverage).toEqual(initial.coverage)
    expect(next.prompt).not.toContain(m.sentences[0].text)
  })
  it('provides the whole long material and sends no blocks on forward, backward or distant jumps', () => {
    const m = material(240, 100), initial = companionMaterial(m, m.sentences[0].id, 'listen', true)
    expect(initial.coverage).toEqual({ first: 0, last: 239, total: 240 })
    expect(data(initial.prompt).content).toHaveLength(240)
    for (const index of [26, 180, 239, 4]) {
      const result = companionMaterial(m, m.sentences[index].id, 'listen', false)
      expect(result.coverage).toEqual(initial.coverage)
      expect(result.prompt).toContain(`接下来进行到第 ${index + 1} 句`)
      expect(result.prompt.length).toBeLessThan(100)
      expect(result.prompt).not.toContain(m.sentences[index].text)
    }
  })
  it('refuses an oversized escaped full material before starting instead of sending incomplete blocks', () => {
    const m = material(40)
    m.sentences.forEach((s, i) => { s.text = `${i}:` + '\\"\n'.repeat(2000) })
    for (const index of [0, 19, 39]) {
      expect(() => companionMaterial(m, m.sentences[index].id, 'listen', true)).toThrow('没有截断')
    }
  })
  it('keeps blind-listening protection and the whole-article flow instructions distinct', () => {
    const m = material(3)
    expect(companionMaterial(m, m.sentences[1].id, 'blind', true).prompt).toContain('不要开场复述')
    const flow = companionMaterial(m, m.sentences[1].id, 'flow', true)
    expect(data(flow.prompt).content).toHaveLength(3)
    expect(flow.prompt).not.toContain('只围绕当前句')
  })
  it('rejects oversized composed prompts explicitly even with custom templates', () => {
    const m = material(9, 9900)
    expect(() => companionMaterial(m, m.sentences[0].id, 'flow', true)).toThrow('没有截断')
  })
  it('numbers natural sentences once while accepting any of their playable chunks', () => {
    const m = material(3)
    m.sentences.forEach((sentence, index) => { sentence.sentenceIndex = index < 2 ? 0 : 1 })
    const initial = companionMaterial(m, m.sentences[1].id, 'listen', true)
    expect(initial.coverage).toEqual({ first: 0, last: 1, total: 2 })
    expect(initial.source).toMatchObject({ sentenceId: m.sentences[0].id, index: 0, quote: `${m.sentences[0].text} ${m.sentences[1].text}` })
    const payload = data(initial.prompt)
    expect(payload.total).toBe(2)
    expect(payload.current).toBe(1)
    expect(payload.currentText).toBe(initial.source.quote)
    expect(payload.content).toEqual([
      `[001] ${m.sentences[0].text} ${m.sentences[1].text}`,
      `[002] ${m.sentences[2].text}`
    ])
    const next = companionMaterial(m, m.sentences[1].id, 'listen', false)
    expect(next.prompt).toContain('接下来进行到第 1 句')
    expect(companionMaterial(m, m.sentences[2].id, 'listen', false).prompt).toContain('接下来进行到第 2 句')
  })
})
