import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
vi.mock('electron', () => ({ app: {}, dialog: {}, ipcMain: {}, safeStorage: {}, protocol: {} }))
import { TrainerStore } from './trainer-store'
import { LearningNotebook } from './learning-notebook'
import { mediaRange, videoInputSchema } from './trainer-service'
import { TrainerRuntime } from './trainer-runtime'

describe('trainer archive and media boundaries', () => {
  it('persists progress and assessment independently of conversations and retains material card provenance', () => {
    const dir = mkdtempSync(join(tmpdir(), 'speakhub-trainer-test-'))
    const store = new TrainerStore(dir), notebook = new LearningNotebook(dir)
    const sentenceId = randomUUID()
    const material = store.add({ title: 'A real conversation', kind: 'video', audio: 'abc.mp3', offset: 60, url: 'https://example.com/video', sentences: [{ id: sentenceId, text: 'What are you up to?', start: 1, end: 2 }] })
    store.progress(material.id, { ...material.progress, mode: 'shadow', rate: 0.8 })
    store.attempt({ materialId: material.id, sentenceId, text: 'What are you up to', mode: 'shadow', engine: 'whisper', score: 100 })
    const input = { title: 'up to', kind: 'expression' as const, materialSource: { materialId: material.id, sentenceId, title: material.title, quote: material.sentences[0].text, start: 61 } }
    const card = notebook.captureMaterial(input)
    expect(notebook.captureMaterial(input).id).toBe(card.id)
    const reread = new TrainerStore(dir)
    expect(reread.get(material.id).progress.rate).toBe(0.8)
    expect(reread.list().attempts[0].engine).toBe('whisper')
    expect(new LearningNotebook(dir).view([]).events.find(e => e.cardId === card.id)?.materialSource?.start).toBe(61)
    reread.remove(material.id)
    expect(new LearningNotebook(dir).view([]).cards).toHaveLength(1)
    expect(reread.list().attempts).toHaveLength(0)
  })
  it('rejects cross-material attempts and invalid progress before writing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'speakhub-trainer-test-')), store = new TrainerStore(dir)
    const material = store.add({ title: 'one', kind: 'text', offset: 0, sentences: [{ id: randomUUID(), text: 'Hello.' }] })
    const before = readFileSync(join(dir, 'trainer-library.json'), 'utf8')
    expect(() => store.progress(material.id, { ...material.progress, index: 1 })).toThrow()
    expect(() => store.attempt({ materialId: material.id, sentenceId: randomUUID(), text: 'Hello', mode: 'blind', engine: 'dictation', score: 100 })).toThrow()
    expect(readFileSync(join(dir, 'trainer-library.json'), 'utf8')).toBe(before)
  })
  it('recovers a valid backup without overwriting it with damaged data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'speakhub-trainer-test-')), store = new TrainerStore(dir)
    const m = store.add({ title: 'one', kind: 'text', offset: 0, sentences: [{ id: randomUUID(), text: 'Hello.' }] })
    store.progress(m.id, { ...m.progress, rate: 0.8 })
    writeFileSync(join(dir, 'trainer-library.json'), '{broken')
    const recovered = new TrainerStore(dir); recovered.progress(m.id, { ...m.progress, rate: 0.5 })
    expect(new TrainerStore(dir).get(m.id).progress.rate).toBe(0.5)
    expect(JSON.parse(readFileSync(join(dir, 'trainer-library.json.bak'), 'utf8')).materials).toHaveLength(1)
  })
  it('validates extraction windows and protocol', () => {
    expect(videoInputSchema.safeParse({ url: 'file:///C:/secret', vocals: false }).success).toBe(false)
    expect(videoInputSchema.safeParse({ url: 'https://example.com', vocals: false, start: 10 }).success).toBe(false)
    expect(videoInputSchema.safeParse({ url: 'https://example.com', vocals: false, start: 10, end: 5 }).success).toBe(false)
  })
  it('handles media seeking, suffixes and unsatisfiable ranges', () => {
    expect(mediaRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 })
    expect(mediaRange('bytes=-20', 100)).toEqual({ start: 80, end: 99 })
    expect(mediaRange('bytes=50-', 100)).toEqual({ start: 50, end: 99 })
    expect(() => mediaRange('bytes=101-', 100)).toThrow()
    expect(() => mediaRange('bytes=1-2,4-5', 100)).toThrow()
  })
  it('uploads bounded binary multipart data without Chromium Blob streams', async () => {
    const runtime = new TrainerRuntime('unused', 'unused', () => ({}))
    vi.spyOn(runtime, 'start').mockResolvedValue()
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ok: true, text: 'Hello.' }), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect(await runtime.upload('/api/transcribe', 'audio', new Uint8Array([0, 1, 255]), 'a"b.webm', 'audio/webm', { accent: 'en-US' })).toEqual({ ok: true, text: 'Hello.' })
      const init = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1]
      expect(init.body).toBeInstanceOf(Uint8Array)
      const content = Buffer.from(init.body as Uint8Array)
      expect(content.includes(Buffer.from([0, 1, 255]))).toBe(true)
      expect(content.toString()).toContain('filename="a_b.webm"')
      expect(content.toString()).toContain('name="accent"\r\n\r\nen-US')
    } finally { vi.unstubAllGlobals() }
  })
})
