import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TtsCache, type TtsAudio } from './tts-cache'
import { LearningNotebook } from './learning-notebook'
import { cardAudioAccent as accent, cardAudioVoice as voice } from '../shared/card-audio'

const audio = (): TtsAudio => ({ audio_b64: Buffer.concat([Buffer.from('ID3'), Buffer.alloc(800, 1)]).toString('base64'), mime: 'audio/mpeg', marks: [{ w: 'hello', t: 0, d: .5 }] })
let root: string
let caches: TtsCache[]
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'speakhub-tts-')); caches = [] })
afterEach(async () => { for (const cache of caches) { cache.dispose(); await cache.clear() }; await rm(root, { recursive: true, force: true }) })
const makeCache = (synthesize = vi.fn(async () => audio()), limit?: number) => {
  const cache = new TtsCache(join(root, 'audio'), synthesize, limit)
  caches.push(cache)
  return { cache, synthesize }
}

describe('persistent card audio and shared TTS', () => {
  it('saves real MP3 bytes and word marks, then plays from disk after restart without synthesis', async () => {
    const first = makeCache()
    await first.cache.get('  hello  ', accent, voice)
    const files = await readdir(first.cache.directory)
    expect(files).toHaveLength(2)
    expect(files.every(file => /^[a-f0-9]{64}\.(mp3|json)$/.test(file))).toBe(true)
    expect(await readFile(join(first.cache.directory, files.find(file => file.endsWith('.mp3'))!))).toEqual(Buffer.from(audio().audio_b64, 'base64'))
    first.cache.dispose()
    const restarted = makeCache(vi.fn(async () => { throw new Error('offline: Python must not start') }))
    expect(await restarted.cache.get('hello', accent, voice)).toEqual(audio())
    expect(restarted.synthesize).not.toHaveBeenCalled()
  })

  it('joins background and clicked requests, and keys by text, accent and voice', async () => {
    let finish!: (value: TtsAudio) => void
    const { cache, synthesize } = makeCache(vi.fn(() => new Promise<TtsAudio>(resolve => { finish = resolve })))
    const notebook = new LearningNotebook(root)
    const card = notebook.create({ title: 'hello', kind: 'word' })
    cache.prepareCards([card])
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1))
    const one = cache.get('hello', accent, voice), two = cache.get('hello', accent, voice)
    finish(audio()); expect(await Promise.all([one, two])).toEqual([audio(), audio()])
    expect(synthesize).toHaveBeenCalledTimes(1)
    synthesize.mockImplementation(async () => audio())
    await cache.get('hello', 'en-US', 'en-US-AvaNeural')
    await cache.get('Hello', accent, voice)
    expect(synthesize).toHaveBeenCalledTimes(3)
  })

  it('prepares new/collected cards only after commit, updates edited speech and ignores review/meaning changes', async () => {
    const { cache, synthesize } = makeCache(), notebook = new LearningNotebook(root)
    notebook.onCardsChanged = cards => {
      const saved = JSON.parse(readFileSync(join(root, 'learning-notebook.json'), 'utf8'))
      expect(saved.cards).toEqual(notebook.snapshot().cards)
      cache.prepareCards(cards)
    }
    const created = notebook.create({ title: 'hello', kind: 'word', wordDetails: { originalSentence: 'Hello from the original.' }, example: 'Do not synthesize this hidden example.' })
    expect(synthesize).not.toHaveBeenCalled() // No network work blocks creation.
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(2))
    await cache.get('Hello from the original.', accent, voice)
    expect(synthesize.mock.calls.map(call => (call as unknown as string[])[0])).toEqual(['hello', 'Hello from the original.'])
    const rated = notebook.rate(created.id, 'remembered')
    notebook.edit(created.id, { ...rated, explanation: 'Only the meaning changes.' })
    await cache.get('hello', accent, voice); expect(synthesize).toHaveBeenCalledTimes(2)
    const current = notebook.cardsForPractice([created.id])[0]
    notebook.edit(created.id, { ...current, wordDetails: { originalSentence: 'A new original sentence.' } })
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(3))
    await cache.get('A new original sentence.', accent, voice)
    const id = '11111111-1111-4111-8111-111111111111'
    notebook.captureWord(id, 'welcome', 0, 'message', 'Welcome to the club.')
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(5))
    await cache.get('Welcome to the club.', accent, voice)
    expect(notebook.cardsForPractice([created.id])[0].repetitions).toBe(1)
  })

  it('cannot fail or roll back a committed card when a background observer fails', () => {
    const notebook = new LearningNotebook(root)
    notebook.onCardsChanged = () => { throw new Error('audio unavailable') }
    const card = notebook.create({ title: 'saved', kind: 'word' })
    expect(new LearningNotebook(root).cardsForPractice([card.id])[0].title).toBe('saved')
  })

  it('recovers after failed synthesis and never stores an error or negative result', async () => {
    const { cache, synthesize } = makeCache(vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(audio()))
    await expect(cache.get('hello', accent, voice)).rejects.toThrow('offline')
    expect(await readdir(cache.directory)).toEqual([])
    expect(await cache.get('hello', accent, voice)).toEqual(audio())
    expect(synthesize).toHaveBeenCalledTimes(2)
  })

  it('rejects malformed audio instead of poisoning the persistent cache', async () => {
    const { cache } = makeCache(vi.fn().mockResolvedValueOnce({ ...audio(), audio_b64: Buffer.from('<html>an error</html>').toString('base64') }).mockResolvedValue(audio()))
    await expect(cache.get('hello', accent, voice)).rejects.toThrow('音频无效')
    expect(await readdir(cache.directory)).toEqual([])
    await expect(cache.get('hello', accent, voice)).resolves.toEqual(audio())
  })

  it('lets a clicked word bypass unrelated background work without starting the queued sentence early', async () => {
    let finish!: (value: TtsAudio) => void
    const synthesize = vi.fn(async (text: string) => text === 'background' ? new Promise<TtsAudio>(resolve => { finish = resolve }) : audio())
    const cache = new TtsCache(join(root, 'audio'), synthesize); caches.push(cache)
    const card = new LearningNotebook(root).create({ title: 'background', kind: 'word', example: 'The queued sentence.' })
    cache.prepareCards([card])
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1))
    expect(await cache.get('clicked', accent, voice)).toEqual(audio())
    expect(synthesize.mock.calls.map(call => call[0])).toEqual(['background', 'clicked'])
    finish(audio())
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(3))
    await cache.get('The queued sentence.', accent, voice)
  })

  it('backs off failed background preparation while allowing an immediate explicit retry', async () => {
    const { cache, synthesize } = makeCache(vi.fn().mockRejectedValue(new Error('offline')))
    const card = new LearningNotebook(root).create({ title: 'hello', kind: 'word' })
    cache.prepareCards([card])
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1))
    await expect(cache.get('hello', accent, voice)).rejects.toThrow('offline')
    const attempts = synthesize.mock.calls.length
    cache.prepareCards([card]); cache.prepareCards([card])
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(synthesize).toHaveBeenCalledTimes(attempts)
    synthesize.mockResolvedValue(audio())
    await expect(cache.get('hello', accent, voice)).resolves.toEqual(audio())
  })

  it('repairs corrupt entries and cleans partial files while preserving unrelated files', async () => {
    const { cache } = makeCache()
    await cache.get('hello', accent, voice)
    const file = (await readdir(cache.directory)).find(file => file.endsWith('.mp3'))!
    await writeFile(join(cache.directory, file), 'damaged')
    await writeFile(join(cache.directory, 'a'.repeat(64) + '.mp3.tmp'), 'partial')
    await writeFile(join(cache.directory, 'b'.repeat(64) + '.mp3'), 'orphan')
    await writeFile(join(cache.directory, 'keep.txt'), 'unrelated')
    const restarted = makeCache()
    expect(await restarted.cache.get('hello', accent, voice)).toEqual(audio())
    expect(restarted.synthesize).toHaveBeenCalledTimes(1)
    expect((await readdir(cache.directory)).sort()).toEqual([file, file.replace('.mp3', '.json'), 'keep.txt'].sort())
  })

  it('enforces a byte limit including metadata and preserves the most recently played entry across restart', async () => {
    const { cache } = makeCache(undefined, 2200)
    await cache.get('one', accent, voice)
    const oldest = (await readdir(cache.directory)).find(file => file.endsWith('.mp3'))!
    await utimes(join(cache.directory, oldest), new Date(0), new Date(0))
    cache.dispose()
    const restarted = makeCache(undefined, 2200)
    await restarted.cache.get('two', accent, voice)
    await restarted.cache.get('one', accent, voice)
    await new Promise(resolve => setTimeout(resolve, 5))
    await restarted.cache.get('three', accent, voice)
    const files = await readdir(cache.directory)
    const sizes = await Promise.all(files.map(async file => (await readFile(join(cache.directory, file))).length))
    expect(sizes.reduce((total, size) => total + size, 0)).toBeLessThanOrEqual(2200)
    expect(files).toHaveLength(4)
    const offline = makeCache(vi.fn(async () => { throw new Error('offline') }), 2200)
    await expect(offline.cache.get('one', accent, voice)).resolves.toEqual(audio())
    await expect(offline.cache.get('three', accent, voice)).resolves.toEqual(audio())
    await expect(offline.cache.get('two', accent, voice)).rejects.toThrow('offline')
  })

  it('keeps the last replay when writes and playback share a timestamp', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { cache } = makeCache(undefined, 2200)
      await cache.get('one', accent, voice)
      await cache.get('two', accent, voice)
      await cache.get('one', accent, voice)
      await cache.get('three', accent, voice)
      const offline = makeCache(vi.fn(async () => { throw new Error('offline') }), 2200)
      await expect(offline.cache.get('one', accent, voice)).resolves.toEqual(audio())
      await expect(offline.cache.get('two', accent, voice)).rejects.toThrow('offline')
    } finally { vi.useRealTimers() }
  })

  it('clears queued work and rejects late synthesis without recreating deleted user data', async () => {
    let finish!: (value: TtsAudio) => void
    const { cache, synthesize } = makeCache(vi.fn(() => new Promise<TtsAudio>(resolve => { finish = resolve })))
    const pending = cache.get('hello', accent, voice)
    const rejection = expect(pending).rejects.toThrow('停止')
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1))
    await cache.clear()
    finish(audio()); await rejection
    expect(await readdir(cache.directory)).toEqual([])
    synthesize.mockImplementation(async () => audio())
    expect(await cache.get('fresh', accent, voice)).toEqual(audio())
  })

  it('still plays online audio when the cache directory cannot be written', async () => {
    await writeFile(join(root, 'audio'), 'a file, not a directory')
    const { cache } = makeCache()
    expect(await cache.get('hello', accent, voice)).toEqual(audio())
    // Restore the isolated test directory so generic cleanup can run normally.
    await rm(join(root, 'audio'))
  })
})
