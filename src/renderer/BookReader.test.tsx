// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { SpeakSubApi } from '../shared/types'
import type { Book, BookChapter } from '../shared/books'
import { BookReader } from './BookReader'

const book: Book = { id: 'a'.repeat(64), title: 'One book', author: 'Jane', chapters: [{ title: 'Intro', count: 2 }, { title: 'Last', count: 1 }],
  progress: { id: 'a'.repeat(64), chapter: 0, paragraph: 0, offset: 0, voice: 'en-GB-SoniaNeural', rate: .8 } }
const first: BookChapter = { paragraphs: ['One. Two.'], sentences: [{ paragraph: 0, offset: 0, end: 5 }, { paragraph: 0, offset: 5, end: 9 }] }
const second: BookChapter = { paragraphs: ['End.'], sentences: [{ paragraph: 0, offset: 0, end: 4 }] }
const sound = { audio_b64: 'SUQz', mime: 'audio/mpeg', marks: [] }
const play = vi.fn(async () => {})
const pause = vi.fn()
let root: ReturnType<typeof createRoot>, container: HTMLElement
let player: HTMLAudioElement
const start = vi.fn(async () => {})
const click = async (name: string) => {
  const button = [...container.querySelectorAll('button')].find(b => b.textContent?.includes(name))!
  await act(async () => button.click())
}
const current = () => container.querySelector('.bk-current')?.textContent
const selected = () => [...container.querySelectorAll('.bk-current')].map(node => node.textContent)
const mode = async (value: string) => {
  const field = container.querySelector<HTMLSelectElement>('[aria-label="阅读模式"]')!
  await act(async () => { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })) })
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Audio', class {
    constructor() { player = this as unknown as HTMLAudioElement }
    play = play
    pause = pause
  })
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  window.speaksub = { books: { list: async () => [book], chapter: async (_: string, i: number) => i ? second : first, save: vi.fn(async () => {}) },
    trainer: { tts: vi.fn(async () => sound) } } as unknown as SpeakSubApi
  await act(async () => root.render(<BookReader hidden={false} chat={{ ready: true, busy: false, startVoice: start, end: async () => {} }}/>))
  await click('继续精读')
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
it('discards delayed online audio on navigation and hides text during blind listening', async () => {
  let done!: (data: typeof sound) => void
  vi.mocked(window.speaksub.trainer.tts).mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  await click('播放')
  await click('下一句')
  await act(async () => done(sound))
  expect(play).not.toHaveBeenCalled()
  expect(current()).toBe('Two.')
  await mode('blind')
  expect(container.textContent).not.toContain('Two.')
  await click('显示原文')
  expect(current()).toBe('Two.')
})
it('continues across chapters only after audio ends, with saved voice and speed', async () => {
  await mode('flow')
  await click('播放')
  expect(player.playbackRate).toBe(.8)
  expect(window.speaksub.trainer.tts).toHaveBeenCalledWith('One.', 'en-GB', 'en-GB-SoniaNeural')
  expect(current()).toBe('One.')
  for (const text of ['Two.', 'End.']) {
    await act(async () => { player.onended!(new Event('ended')) })
    expect(current()).toBe(text)
  }
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({ chapter: 1, offset: 0 }))
  await act(async () => { player.onended!(new Event('ended')) })
  expect(play).toHaveBeenCalledTimes(3)
})
it('plays a grouped unit and advances after its last sentence in flow mode', async () => {
  await mode('flow')
  await click('再并入一句')
  await click('播放')
  expect(window.speaksub.trainer.tts).toHaveBeenCalledWith('One. Two.', 'en-GB', 'en-GB-SoniaNeural')
  await act(async () => { player.onended!(new Event('ended')) })
  expect(current()).toBe('End.')
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({ chapter: 1, offset: 0 }))
})
async function openParagraphs() {
  const paragraphs = ['First. Second.', 'Third word.', 'Fourth.', 'Fifth.', 'Sixth.']
  const sentences = [{ paragraph: 0, offset: 0, end: 7 }, { paragraph: 0, offset: 7, end: 14 },
    ...paragraphs.slice(1).map((line, i) => ({ paragraph: i + 1, offset: 0, end: line.length }))]
  await click('书架')
  window.speaksub.books.chapter = async () => ({ paragraphs, sentences })
  await click('继续精读')
  expect([...container.querySelectorAll('.bk-lines p')].map(p => p.textContent)).toEqual(paragraphs)
}
it('groups consecutive sentences across paragraphs and collapses the unit on demand', async () => {
  await openParagraphs()
  const sentences = container.querySelectorAll<HTMLElement>('.bk-sentence')
  await act(async () => sentences[0].click())
  await click('再并入一句')
  await click('再并入一句')
  expect(selected()).toEqual(['First.', 'Second.', 'Third word.'])
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0, unitEnd: 2 }))
  await click('播放')
  expect(window.speaksub.trainer.tts).toHaveBeenCalledWith('First. Second. Third word.', 'en-GB', 'en-GB-SoniaNeural')
  await click('拆回首句')
  expect(selected()).toEqual(['First.'])
  expect(vi.mocked(window.speaksub.books.save).mock.calls.at(-1)![0].unitEnd).toBeUndefined()
  await click('再并入一句')
  await click('再并入一句')
  await act(async () => sentences[3].click())
  expect(selected()).toEqual(['Fourth.'])
})
it('selects within whole paragraphs, plays one sentence and looks up a selection in a different sentence', async () => {
  await openParagraphs()
  const lookup = vi.fn(async () => ({ found: false, entries: [], suggestions: [] }))
  Object.assign(window.speaksub, { dictionary: { lookup } })
  const sentences = container.querySelectorAll<HTMLElement>('.bk-sentence')
  await act(async () => sentences[1].click())
  expect(current()).toBe('Second.')
  expect(lookup).not.toHaveBeenCalled()
  await click('播放')
  await act(async () => { player.onended!(new Event('ended')) })
  expect(current()).toBe('Second.')
  expect(window.speaksub.trainer.tts).toHaveBeenCalledExactlyOnceWith('Second.', 'en-GB', 'en-GB-SoniaNeural')
  const range = document.createRange()
  range.setStart(sentences[2].firstChild!, 0)
  range.setEnd(sentences[2].firstChild!, 10)
  window.getSelection()!.addRange(range)
  await act(async () => { sentences[2].dispatchEvent(new MouseEvent('mouseup', { bubbles: true })) })
  expect(current()).toBe('Third word.')
  expect(lookup).toHaveBeenCalledWith('Third word', 'Third word.')
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({ paragraph: 1, offset: 0 }))
})
it('warms only the selected and next three sentences after opt-in without playing them', async () => {
  await openParagraphs()
  vi.useFakeTimers()
  const toggle = container.querySelector<HTMLInputElement>('.bk-options input')!
  await act(async () => toggle.click())
  await vi.advanceTimersByTimeAsync(250)
  expect(vi.mocked(window.speaksub.trainer.tts).mock.calls.map(c => c[0])).toEqual(['First.', 'Second.', 'Third word.', 'Fourth.'])
  expect(play).not.toHaveBeenCalled()
  await click('下一句')
  await vi.advanceTimersByTimeAsync(250)
  expect(vi.mocked(window.speaksub.trainer.tts).mock.calls.map(c => c[0])).toEqual(['First.', 'Second.', 'Third word.', 'Fourth.', 'Fifth.'])
})
it('drops stale work on jumps and allows foreground playback during a pending prefetch', async () => {
  await openParagraphs()
  vi.useFakeTimers()
  const tts = vi.mocked(window.speaksub.trainer.tts)
  let done!: (data: typeof sound) => void
  tts.mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  await act(async () => container.querySelector<HTMLInputElement>('.bk-options input')!.click())
  await vi.advanceTimersByTimeAsync(250)
  await act(async () => container.querySelectorAll<HTMLElement>('.bk-sentence')[4].click())
  await click('播放')
  expect(play).toHaveBeenCalledOnce()
  await act(async () => container.querySelector<HTMLInputElement>('.bk-options input')!.click())
  done(sound)
  await vi.advanceTimersByTimeAsync(300)
  expect(tts.mock.calls.map(c => c[0])).toEqual(['First.', 'Fifth.'])
})

it('stops delayed playback for the session shortcut, mutes before replay and never sends navigation by itself', async () => {
  const talk = vi.fn(async () => {})
  const mute = vi.fn(async () => {})
  let shortcut!: (id: string) => void
  Object.assign(window.speaksub.books, { talk, mute, onVoiceShortcut: (listener: typeof shortcut) => { shortcut = listener; return () => {} } })
  const session = { mode: 'voice', id: 'session' } as import('../shared/types').PracticeSession
  const render = (active: boolean) => act(async () => root.render(<BookReader hidden={false}
    chat={{ ready: true, busy: false, startVoice: start, end: async () => {}, session, microphone: { active, available: true, shortcut: 'F9' } }}/>))
  await render(false)
  let done!: (data: typeof sound) => void
  vi.mocked(window.speaksub.trainer.tts).mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  await click('下一句')
  await click('播放')
  await act(async () => shortcut('old'))
  expect(talk).not.toHaveBeenCalled()
  await act(async () => shortcut('session'))
  expect(talk).toHaveBeenCalledWith('session', expect.objectContaining({ offset: 5 }))
  await act(async () => done(sound))
  expect(play).not.toHaveBeenCalled()
  await render(true)
  mute.mockClear()
  await click('重播')
  expect(mute).toHaveBeenCalledBefore(play)
  await click('上一句')
  expect(talk).toHaveBeenCalledOnce()
  expect(container.textContent).toContain('F9')
})
it('sends the grouped reading unit when opening the microphone', async () => {
  const talk = vi.fn(async () => {})
  const mute = vi.fn(async () => {})
  Object.assign(window.speaksub.books, { talk, mute, onVoiceShortcut: () => () => {} })
  const session = { mode: 'voice', id: 'session' } as import('../shared/types').PracticeSession
  await act(async () => root.render(<BookReader hidden={false}
    chat={{ ready: true, busy: false, startVoice: start, end: async () => {}, session, microphone: { active: false, available: true, shortcut: 'F9' } }}/>))
  await click('再并入一句')
  await click('开麦提问')
  expect(talk).toHaveBeenCalledWith('session', expect.objectContaining({ offset: 0, unitEnd: 1 }))
})
