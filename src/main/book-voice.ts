import { bookUnit, sentenceText, type BookChapter } from '../shared/books'
import { resolvePromptTemplate, type PromptOverrides } from '../shared/prompt-templates'
import type { BookStore } from './book-store'

export function resolveBookVoiceOpening(overrides: PromptOverrides = {}) {
  return resolvePromptTemplate('book.voice', overrides)
}

type Location = ReturnType<BookStore['resolve']>
type VoiceControls = {
  pause(): Promise<void>
  ready(): Promise<void>
  send(prompt: string): Promise<void>
  unmute(): Promise<void>
  available(): boolean
}

// Always keep the complete reading unit. Expand contiguously within the
// surrounding paragraphs, even when one unusually long paragraph fills the window.
function windowFor(data: BookChapter, i: number, end: number) {
  const firstParagraph = data.sentences[i].paragraph
  const lastParagraph = data.sentences[end].paragraph
  const lines = new Map<number, string>()
  let words = 0, chars = 0
  function include(n: number, focus = false) {
    const sentence = data.sentences[n]
    if (!sentence) return false
    if (!focus && (sentence.paragraph < firstParagraph - 1 || sentence.paragraph > lastParagraph + 1)) return false
    const text = sentenceText(data, sentence)
    const count = text.split(/\s+/).length
    if (chars + text.length > 6000) {
      if (focus) throw new Error('当前精读单元超过 6,000 字符，请结束语音并调整分句。')
      return false
    }
    if (!focus && words + count > 300) return false
    words += count
    chars += text.length
    lines.set(n, text)
    return true
  }
  for (let n = i; n <= end; n++) include(n, true)
  let left = true, right = true
  for (let d = 1; left || right; d++) {
    left = left && include(i - d)
    right = right && include(end + d)
  }
  return [...lines].sort(([a], [b]) => a - b)
}

export class BookVoice {
  private covered = new Set<string>()
  private focus?: string
  private generation = 0
  private opening?: Promise<void>
  private pending?: Location
  private syncing?: Promise<void>

  constructor(readonly bookId: string, private controls: VoiceControls) {}

  get busy() { return !!this.opening }
  get revision() { return this.generation }

  private async sendLocation({ at, data, i, end }: Location) {
    const number = (n: number) => (at.chapter + 1) + '-' + (n + 1)
    const focus = end > i ? number(i) + '–' + number(end) : number(i)
    if (this.focus === focus) return
    if (!this.controls.available()) throw new Error('当前精读对话不可用，请回到原书和原对话。')
    bookUnit(data, i, end)
    const focusKeys = Array.from({ length: end - i + 1 }, (_, n) => number(i + n))
    const lines = focusKeys.every(key => this.covered.has(key)) ? [] : windowFor(data, i, end)
      .filter(([n]) => !this.covered.has(number(n)))
      .map(([n, text]) => ({ 编号: number(n), 段: data.sentences[n].paragraph + 1, 原文: text }))
    const prompt = '精读位置更新，请等待我开口。' + JSON.stringify({
      当前句: number(i), 单元末句: end > i ? number(end) : undefined, 补充书文: lines.length ? lines : undefined
    })
    await this.controls.send(prompt)
    // Acknowledgement survives a later provider mute failure or cancelled opening.
    for (const line of lines) this.covered.add(line.编号)
    this.focus = focus
  }

  private sync(location: Location) {
    this.pending = location
    if (!this.syncing) {
      this.syncing = (async () => {
        try {
          while (this.pending) {
            const next = this.pending
            this.pending = undefined
            await this.sendLocation(next)
          }
        } finally {
          this.syncing = undefined
        }
      })()
    }
    return this.syncing
  }

  async context(location: Location) {
    if (location.at.id !== this.bookId) throw new Error('请先结束另一册书的语音陪读。')
    await this.sync(location)
  }

  pause() {
    this.generation++
    return this.controls.pause()
  }

  async resume(location: Location) {
    if (location.at.id !== this.bookId) throw new Error('请先结束另一册书的语音陪读。')
    if (this.opening) throw new Error('正在同步精读单元，请稍候。')
    const generation = this.generation
    const check = () => {
      if (generation !== this.generation || !this.controls.available()) throw new Error('开麦已取消，请回到原书和原对话重试。')
    }
    const open = async () => {
      try {
        check()
        await this.controls.pause()
        check()
        await this.controls.ready()
        check()
        await this.sync(location)
        check()
        await this.controls.unmute()
        check()
      } catch (error) {
        await this.controls.pause()
        throw error
      }
    }
    this.opening = open()
    try { await this.opening } finally { this.opening = undefined }
  }

  async settle() {
    this.pending = undefined
    try { await this.pause() }
    finally { await Promise.allSettled([this.opening, this.syncing]) }
  }
}
