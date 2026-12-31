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
const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(label))
const click = async (name: string) => {
  const found = button(name)
  if (!found) throw new Error('找不到按钮：' + name)
  await act(async () => found.click())
}
const clickLabel = async (name: string) => {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
  if (!found) throw new Error('找不到按钮：' + name)
  await act(async () => found.click())
}
const choose = async (label: string, value: string) => {
  const field = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
  if (!field) throw new Error('找不到选择框：' + label)
  await act(async () => { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })) })
}
const current = () => container.querySelector('.bk-current')?.textContent
const selected = () => [...container.querySelectorAll('.bk-current')].map(node => node.textContent)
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
  window.speaksub = { books: { list: async () => [book], chapter: async (_: string, i: number) => i ? second : first, save: vi.fn(async () => {}), audio: vi.fn(async () => {}) },
    trainer: { tts: vi.fn(async () => sound) } } as unknown as SpeakSubApi
  await act(async () => root.render(<BookReader hidden={false} chat={{ ready: true, busy: false, startVoice: start, end: async () => {} }}/>))
  await click('继续精读')
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  delete book.progress.unitEnd
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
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

it('plays continuously across chapters after audio ends, with saved voice and speed', async () => {
  expect(button('下一句')).toBeUndefined()
  expect(button('上一句')).toBeUndefined()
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
it('plays a clicked sentence immediately and loops only that sentence in loop mode', async () => {
  await click('单句循环')
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({ playback: 'loop' }))
  const sentences = container.querySelectorAll<HTMLElement>('.bk-sentence')
  await act(async () => sentences[1].click())
  expect(current()).toBe('Two.')
  expect(window.speaksub.trainer.tts).toHaveBeenCalledExactlyOnceWith('Two.', 'en-GB', 'en-GB-SoniaNeural')
  const calls = vi.mocked(window.speaksub.trainer.tts).mock.calls.length
  await act(async () => { player.onended!(new Event('ended')) })
  expect(current()).toBe('Two.')
  expect(vi.mocked(window.speaksub.trainer.tts).mock.calls.length).toBe(calls + 1)
  expect(window.speaksub.trainer.tts).toHaveBeenLastCalledWith('Two.', 'en-GB', 'en-GB-SoniaNeural')
})
it('discards delayed online audio on chapter navigation and masks text during blind listening', async () => {
  let done!: (data: typeof sound) => void
  vi.mocked(window.speaksub.trainer.tts).mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  await click('播放')
  await choose('选择章节', '1')
  await act(async () => done(sound))
  expect(play).not.toHaveBeenCalled()
  expect(current()).toBe('End.')
  await click('盲听')
  expect(container.querySelector('.bk-lines')?.classList.contains('is-blind')).toBe(true)
  expect(container.textContent).toContain('End.')
  await click('显示原文')
  expect(container.querySelector('.bk-lines')?.classList.contains('is-revealed')).toBe(true)
})
it('keeps a saved grouped unit for playback and returns to a single sentence when another is clicked', async () => {
  book.progress.unitEnd = 1
  await click('书架')
  await click('继续精读')
  expect(selected()).toEqual(['One.', 'Two.'])
  await click('播放')
  expect(window.speaksub.trainer.tts).toHaveBeenCalledWith('One. Two.', 'en-GB', 'en-GB-SoniaNeural')
  const sentences = container.querySelectorAll<HTMLElement>('.bk-sentence')
  await act(async () => sentences[1].click())
  expect(selected()).toEqual(['Two.'])
  expect(window.speaksub.trainer.tts).toHaveBeenLastCalledWith('Two.', 'en-GB', 'en-GB-SoniaNeural')
})
it('plays a grouped unit and advances to the next chapter after its last sentence', async () => {
  book.progress.unitEnd = 1
  await click('书架')
  await click('继续精读')
  await click('播放')
  expect(window.speaksub.trainer.tts).toHaveBeenCalledWith('One. Two.', 'en-GB', 'en-GB-SoniaNeural')
  await act(async () => { player.onended!(new Event('ended')) })
  expect(current()).toBe('End.')
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({ chapter: 1, offset: 0 }))
})
it('changes themes, font, size and spacing without interrupting playback and saves appearance', async () => {
  await click('播放')
  pause.mockClear()
  await click('外观')
  await clickLabel('背景：夜间')
  expect(container.querySelector('.bk-reader')?.classList.contains('theme-night')).toBe(true)
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({ appearance: expect.objectContaining({ theme: 'night' }) }))
  await clickLabel('增大字号')
  await clickLabel('增大行距')
  await choose('正文字体', 'sans')
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({
    appearance: { theme: 'night', font: 'sans', fontSize: 23, lineHeight: 1.95 }
  }))
  expect(pause).not.toHaveBeenCalled()
})
it('measures reading pages, turns them and jumps to an entered page without changing the sentence', async () => {
  const view = container.querySelector<HTMLElement>('.bk-text')!
  Object.defineProperty(view, 'clientHeight', { value: 200, configurable: true })
  Object.defineProperty(view, 'scrollHeight', { value: 600, configurable: true })
  Object.defineProperty(view, 'scrollTop', { value: 0, writable: true, configurable: true })
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(container.textContent).toContain('第 1 / 3 页')
  expect(current()).toBe('One.')
  await clickLabel('下一页')
  expect(view.scrollTop).toBe(200)
  expect(container.textContent).toContain('第 2 / 3 页')
  expect(current()).toBe('One.')
  await click('第 2 / 3 页')
  const input = container.querySelector<HTMLInputElement>('input[aria-label="跳到第几页"]')!
  await act(async () => { input.value = '3'; input.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(view.scrollTop).toBe(400)
  expect(container.textContent).toContain('第 3 / 3 页')
  expect(current()).toBe('One.')
})
it('plays a clicked sentence and looks up a selection in a different sentence', async () => {
  await openParagraphs()
  const lookup = vi.fn(async () => ({ found: false, entries: [], suggestions: [] }))
  Object.assign(window.speaksub, { dictionary: { lookup } })
  const sentences = container.querySelectorAll<HTMLElement>('.bk-sentence')
  await act(async () => sentences[1].click())
  expect(current()).toBe('Second.')
  expect(lookup).not.toHaveBeenCalled()
  expect(window.speaksub.trainer.tts).toHaveBeenCalledExactlyOnceWith('Second.', 'en-GB', 'en-GB-SoniaNeural')
  const range = document.createRange()
  range.setStart(sentences[2].firstChild!, 0)
  range.setEnd(sentences[2].firstChild!, 10)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  await act(async () => { sentences[2].dispatchEvent(new MouseEvent('mouseup', { bubbles: true })) })
  expect(current()).toBe('Third word.')
  expect(lookup).toHaveBeenCalledWith('Third word', 'Third word.')
  expect(window.speaksub.books.save).toHaveBeenLastCalledWith(expect.objectContaining({ paragraph: 1, offset: 0 }))
})
it('preloads the next three sentences automatically once playback starts', async () => {
  await openParagraphs()
  vi.useFakeTimers()
  const tts = vi.mocked(window.speaksub.trainer.tts)
  expect(tts).not.toHaveBeenCalled()
  expect(play).not.toHaveBeenCalled()
  await click('播放')
  expect(tts.mock.calls.map(c => c[0])).toEqual(['First.'])
  await vi.advanceTimersByTimeAsync(250)
  expect(tts.mock.calls.map(c => c[0])).toEqual(['First.', 'Second.', 'Third word.', 'Fourth.'])
  expect(play).toHaveBeenCalledOnce()
  expect(current()).toBe('First.')
})
it('drops stale prefetch work but still plays foreground audio immediately', async () => {
  vi.useFakeTimers()
  const tts = vi.mocked(window.speaksub.trainer.tts)
  let done!: (data: typeof sound) => void
  tts.mockImplementation(text => text === 'Two.' ? new Promise(resolve => { done = resolve }) : Promise.resolve(sound))
  await click('播放')
  await vi.advanceTimersByTimeAsync(250)
  expect(tts.mock.calls.map(c => c[0])).toEqual(['One.', 'Two.'])
  expect(play).toHaveBeenCalledOnce()
  await choose('选择章节', '1')
  expect(current()).toBe('End.')
  tts.mockImplementation(async () => sound)
  await click('播放')
  expect(current()).toBe('End.')
  expect(tts.mock.calls.map(c => c[0])).toEqual(['One.', 'Two.', 'End.'])
  expect(play).toHaveBeenCalledTimes(2)
  await act(async () => { done(sound); await Promise.resolve() })
  await vi.advanceTimersByTimeAsync(400)
  expect(tts.mock.calls.map(c => c[0])).toEqual(['One.', 'Two.', 'End.'])
})
it('offers voice companion as a standalone primary action and removes hints and study tools', async () => {
  const voice = button('开启语音陪读')
  expect(voice).toBeDefined()
  expect(voice?.parentElement?.classList.contains('bk-voice-cta')).toBe(true)
  expect(container.querySelector('.bk-hint')).toBeNull()
  expect(container.querySelector('.bk-tools')).toBeNull()
  expect(container.querySelector('.bk-options')).toBeNull()
  expect(button('精读工具')).toBeUndefined()
  expect(container.querySelector('.bk-actions')?.textContent).not.toContain('AI')
  await click('开启语音陪读')
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ chapter: 0, paragraph: 0, offset: 0 }))
})
it('stops delayed playback for the session shortcut, auto-mutes AI dialogue on manual play and controls subtitles', async () => {
  const talk = vi.fn(async () => {})
  const mute = vi.fn(async () => {})
  const context = vi.fn(async () => {})
  const audio = vi.fn(async () => {})
  const toggleSubtitle = vi.fn(async () => {})
  let shortcut!: (id: string) => void
  Object.assign(window.speaksub.books, { talk, mute, context, audio, onVoiceShortcut: (listener: typeof shortcut) => { shortcut = listener; return () => {} } })
  const session = { mode: 'voice', id: 'session' } as import('../shared/types').PracticeSession
  const render = (active: boolean, visible = false) => act(async () => root.render(<BookReader hidden={false}
    chat={{ ready: true, busy: false, startVoice: start, end: async () => {}, session, subtitleVisible: visible,
      toggleSubtitle, microphone: { active, available: true, shortcut: 'F9' } }}/>))
  await render(false)
  const sentences = container.querySelectorAll<HTMLElement>('.bk-sentence')
  await act(async () => sentences[1].click())
  expect(context).toHaveBeenCalledWith('session', expect.objectContaining({ offset: 5 }))
  expect(window.speaksub.trainer.tts).not.toHaveBeenCalled()
  let done!: (data: typeof sound) => void
  vi.mocked(window.speaksub.trainer.tts).mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  mute.mockClear(); audio.mockClear()
  await click('播放')
  await vi.waitFor(() => {
    expect(mute).toHaveBeenCalledWith('session')
    expect(audio).toHaveBeenCalledWith('session', false)
    expect(window.speaksub.trainer.tts).toHaveBeenCalledWith('Two.', 'en-GB', 'en-GB-SoniaNeural')
  })
  await act(async () => shortcut('old'))
  expect(talk).not.toHaveBeenCalled()
  await act(async () => shortcut('session'))
  expect(talk).toHaveBeenCalledWith('session', expect.objectContaining({ offset: 5 }))
  await act(async () => done(sound))
  expect(play).not.toHaveBeenCalled()
  await render(true)
  mute.mockClear()
  await click('重播')
  await vi.waitFor(() => expect(mute).toHaveBeenCalledWith('session'))
  expect(play).toHaveBeenCalled()
  await click('显示字幕')
  expect(toggleSubtitle).toHaveBeenCalledOnce()
  await render(true, true)
  expect(button('隐藏字幕')).toBeDefined()
  expect(container.textContent).toContain('F9')
  expect(button('下一句')).toBeUndefined()
})
it('selects a sentence for discussion without playing, then mutes both AI controls on manual play', async () => {
  const talk = vi.fn(async () => {})
  const mute = vi.fn(async () => {})
  const context = vi.fn(async () => {})
  const audio = vi.fn(async () => {})
  Object.assign(window.speaksub.books, { talk, mute, context, onVoiceShortcut: () => () => {} })
  const session = { mode: 'voice', id: 'session' } as import('../shared/types').PracticeSession
  await act(async () => root.render(<BookReader hidden={false}
    chat={{ ready: true, busy: false, startVoice: start, end: async () => {}, session,
      microphone: { active: true, available: true, shortcut: 'F9' } }}/>))
  const tts = vi.mocked(window.speaksub.trainer.tts)
  window.speaksub.books.audio = audio
  mute.mockClear(); talk.mockClear(); context.mockClear(); tts.mockClear(); audio.mockClear()
  await act(async () => container.querySelectorAll<HTMLElement>('.bk-sentence')[1].click())
  await vi.waitFor(() => {
    expect(context).toHaveBeenCalledWith('session', expect.objectContaining({ paragraph: 0, offset: 5 }))
  })
  expect(tts).not.toHaveBeenCalled()
  expect(play).not.toHaveBeenCalled()
  expect(talk).not.toHaveBeenCalled()
  expect(mute).not.toHaveBeenCalled()
  expect(audio).not.toHaveBeenCalled()
  const switchButton = container.querySelector<HTMLButtonElement>('button[role="switch"]')!
  expect(switchButton.getAttribute('aria-checked')).toBe('true')
  expect(switchButton.textContent).toContain('与 AI 对话：开')
  await click('播放')
  await vi.waitFor(() => {
    expect(tts).toHaveBeenCalledWith('Two.', 'en-GB', 'en-GB-SoniaNeural')
    expect(mute).toHaveBeenCalledWith('session')
    expect(audio).toHaveBeenCalledWith('session', false)
  })
  expect(button('AI 语音：关')).toBeDefined()
  expect(talk).not.toHaveBeenCalled()
})
it('stops local playback and switches discussion context on another sentence without auto-playing or restoring AI dialogue', async () => {
  const talk = vi.fn(async () => {})
  const mute = vi.fn(async () => {})
  const context = vi.fn(async () => {})
  const audio = vi.fn(async () => {})
  Object.assign(window.speaksub.books, { talk, mute, context, audio, onVoiceShortcut: () => () => {} })
  const session = { mode: 'voice', id: 'session' } as import('../shared/types').PracticeSession
  await act(async () => root.render(<BookReader hidden={false}
    chat={{ ready: true, busy: false, startVoice: start, end: async () => {}, session,
      microphone: { active: false, available: true, shortcut: 'F9' } }}/>))
  const tts = vi.mocked(window.speaksub.trainer.tts)
  mute.mockClear(); context.mockClear(); tts.mockClear(); audio.mockClear(); pause.mockClear()
  await click('播放')
  await vi.waitFor(() => expect(tts).toHaveBeenCalledWith('One.', 'en-GB', 'en-GB-SoniaNeural'))
  const sentences = container.querySelectorAll<HTMLElement>('.bk-sentence')
  await act(async () => sentences[1].click())
  expect(current()).toBe('Two.')
  expect(pause).toHaveBeenCalled()
  expect(context).toHaveBeenCalledWith('session', expect.objectContaining({ paragraph: 0, offset: 5 }))
  expect(tts).toHaveBeenCalledTimes(1)
  expect(audio).toHaveBeenLastCalledWith('session', false)
  expect(button('AI 语音：关')).toBeDefined()
  expect(talk).not.toHaveBeenCalled()
})
it('offers a separate AI voice switch without reopening the microphone', async () => {
  const talk = vi.fn(async () => {})
  const mute = vi.fn(async () => {})
  const context = vi.fn(async () => {})
  const audio = vi.fn(async () => {})
  Object.assign(window.speaksub.books, { talk, mute, context, audio, onVoiceShortcut: () => () => {} })
  const session = { mode: 'voice', id: 'session' } as import('../shared/types').PracticeSession
  await act(async () => root.render(<BookReader hidden={false}
    chat={{ ready: true, busy: false, startVoice: start, end: async () => {}, session,
      microphone: { active: false, available: true, shortcut: 'F9' } }}/>))
  audio.mockClear(); talk.mockClear()
  await click('AI 语音：开')
  expect(audio).toHaveBeenCalledWith('session', false)
  expect(button('AI 语音：关')).toBeDefined()
  expect(talk).not.toHaveBeenCalled()
})
it('sends the grouped reading unit when opening the microphone', async () => {
  const talk = vi.fn(async () => {})
  const mute = vi.fn(async () => {})
  const context = vi.fn(async () => {})
  Object.assign(window.speaksub.books, { talk, mute, context, onVoiceShortcut: () => () => {} })
  const session = { mode: 'voice', id: 'session' } as import('../shared/types').PracticeSession
  book.progress.unitEnd = 1
  await click('书架')
  await click('继续精读')
  await act(async () => root.render(<BookReader hidden={false}
    chat={{ ready: true, busy: false, startVoice: start, end: async () => {}, session, microphone: { active: false, available: true, shortcut: 'F9' } }}/>))
  expect(container.querySelector('button[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  await click('与 AI 对话：关')
  expect(talk).toHaveBeenCalledWith('session', expect.objectContaining({ offset: 0, unitEnd: 1 }))
})
