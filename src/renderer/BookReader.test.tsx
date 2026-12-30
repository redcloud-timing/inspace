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
  await act(async () => root.render(<BookReader hidden={false} chat={{ ready: true, busy: false, events: [], start, end: async () => {} }}/>))
  await click('继续精读')
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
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
  await click('显示原句')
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
it('stops audio and pins a discussion to the selected sentence until explicitly changed', async () => {
  await click('播放')
  await click('讨论这句')
  expect(pause).toHaveBeenCalled()
  await click('下一句')
  expect(start).not.toHaveBeenCalled()
  expect(container.querySelector('blockquote')?.textContent).toBe('One.')
  await click('分析句子结构')
  await click('发送')
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 }), '分析句子结构', false)
  await click('改聊当前句')
  expect(container.querySelector('blockquote')?.textContent).toBe('Two.')
})
