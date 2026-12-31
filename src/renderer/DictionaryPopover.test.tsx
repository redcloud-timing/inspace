// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictionaryEntry, DictionaryLookupResponse } from '../shared/dictionary'
import { DictionaryPopover, readSelectedSelection } from './DictionaryPopover'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeEntry(word: string, overrides: Partial<DictionaryEntry> = {}): DictionaryEntry {
  return {
    id: `e_${word}`, word, layer: 'core', matchType: 'exact', inflectionTypes: [], examTags: [], listTags: [],
    wordFamily: [], spellingVariants: [], affixes: [], inflections: {}, senses: [], properNames: [], synonyms: [],
    collocations: [], usageNotes: [], relatedCollocations: [],
    ...overrides
  }
}

const software = makeEntry('software', {
  phonetic: 'ˈsɒftweə(r)', ipaUk: 'ˈsɒftweə(r)', ipaUs: 'ˈsɔːftwer', level: 'A2', examTags: ['CET4'], listTags: ['牛津3000'],
  wordFamily: ['software engineer'], inflections: { plural: 'softwares' },
  audio: { uk: '\\uk\\software.mp3', us: '\\us\\software.mp3' },
  senses: [{
    id: 's1', index: 1, pos: 'n.', zh: '软件, 软件程序', english: 'programs used by a computer', register: [],
    examples: [
      { en: 'You need to install new software on your computer.', zh: '你需要在电脑上安装新软件。', audioKey: '\\ex\\404248df6a89.mp3' },
      { en: 'She writes software for a living.', zh: '她以编写软件为生。' }
    ],
    patterns: ['software engineering'], relations: [{ type: 'synonym', word: 'program' }]
  }],
  synonyms: [{
    id: 'g1', pos: 'n.', coreDiffZh: 'software 指软件，program 可指单个程序。',
    items: [{ word: 'program', entryId: 'e_program', nuanceZh: '程序', register: '通用', collocation: '', exampleEn: 'a computer program', exampleZh: '计算机程序' }]
  }],
  collocations: [{ id: 'c1', text: 'computer software', zh: '计算机软件' }],
  relatedCollocations: [{ id: 'r1', text: 'software engineer', zh: '软件工程师' }],
  usageNotes: [{ kind: 'usage_tip', zh: '不可数名词。' }]
})
const computer = makeEntry('computer', {
  senses: [{
    id: 'cs1', index: 1, pos: 'n.', zh: '计算机, 电脑', english: 'an electronic machine that stores and processes information', register: [],
    examples: [], patterns: [], relations: []
  }]
})

function found(entry: DictionaryEntry): DictionaryLookupResponse {
  return { found: true, query: entry.word, normalizedQuery: entry.word, entries: [entry], suggestions: [], version: '1.2.0', license: 'CC BY-SA 4.0', attribution: 'Open Learner Dict（open-learner-dict）' }
}

describe('DictionaryPopover', () => {
  let container: HTMLDivElement
  let root: Root
  let lookup: ReturnType<typeof vi.fn>
  let audio: ReturnType<typeof vi.fn>
  let openDownloadPage: ReturnType<typeof vi.fn>
  let view: HTMLElement

  const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

  function installApi() {
    lookup = vi.fn(async (raw: string) => {
      if (raw === 'computer') return found(computer)
      if (raw === 'softw') {
        return { found: false, query: raw, normalizedQuery: raw, entries: [], suggestions: ['software'], version: '1.2.0', license: 'CC BY-SA 4.0', message: '本地词典中没有找到这个词条。请检查拼写，或试试下面的候选词。' }
      }
      return found(software)
    })
    audio = vi.fn(async () => ({ found: false, message: '离线发音资源未安装，可在设置中导入音频 MDD，文字查词不受影响。' }))
    openDownloadPage = vi.fn(async () => undefined)
    ;(window as unknown as { speaksub: unknown }).speaksub = { dictionary: { lookup, audio, openDownloadPage } }
  }

  beforeEach(() => {
    installApi()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    view = container
  })

  afterEach(async () => {
    await act(async () => { root.unmount(); await flush() })
    view.remove()
    delete (window as unknown as { speaksub?: unknown }).speaksub
    vi.restoreAllMocks()
  })

  async function render(ui: React.ReactNode) {
    await act(async () => { root.render(ui); await flush() })
  }

  it('discards delayed dictionary audio after closing the popover before a voice discussion', async () => {
    let finish!: (value: unknown) => void
    audio.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const decode = vi.spyOn(window, 'atob')
    await render(<DictionaryPopover query="software"/>)
    await act(async () => view.querySelector<HTMLButtonElement>('[aria-label="播放英式发音"]')!.click())
    await render(null)
    await act(async () => finish({ found: true, dataBase64: 'SUQz' }))
    expect(decode).not.toHaveBeenCalled()
  })

  it('shows English first, reveals Chinese on demand and follows inline words with back navigation', async () => {
    const onFavorite = vi.fn(async () => undefined)
    await render(<DictionaryPopover query="software" sentence="We use software every day." favoriteTerm="software" onFavorite={onFavorite} onClose={() => undefined}/>)
    expect(view.querySelector('.dict-headword')?.textContent).toBe('software')
    let text = view.textContent ?? ''
    expect(text).toContain('programs used by a computer')
    expect(text).toContain('You need to install new software on your computer.')
    expect(text).toContain('难度 A2')
    expect(text).toContain('CC BY-SA 4.0')
    expect(text).not.toContain('软件, 软件程序')
    expect(text).not.toContain('你需要在电脑上安装新软件。')
    expect(text).not.toContain('software 指软件，program 可指单个程序。')
    expect(text).not.toContain('计算机软件')
    expect(text).not.toContain('不可数名词。')
    expect(view.querySelector<HTMLDetailsElement>('.dict-more')?.open).toBe(false)
    expect(view.querySelector('.dict-more')?.textContent).toContain('computer software')
    expect(view.querySelector('.dict-more')?.textContent).not.toContain('计算机软件')
    expect(view.querySelector('[aria-label="播放英式发音"]')).toBeTruthy()
    expect(view.querySelector('[aria-label="播放美式发音"]')).toBeTruthy()
    expect(view.querySelector('[aria-label="播放例句发音"]')).toBeTruthy()

    const toggle = view.querySelector<HTMLButtonElement>('.dict-zh-toggle')!
    expect(toggle.textContent).toBe('显示中文')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => { toggle.click(); await flush() })
    text = view.textContent ?? ''
    expect(text).toContain('软件, 软件程序')
    expect(text).toContain('你需要在电脑上安装新软件。')
    expect(text).toContain('software 指软件，program 可指单个程序。')
    expect(text).toContain('计算机软件')
    expect(text).toContain('不可数名词。')
    expect(text).toContain('programs used by a computer')
    expect(toggle.textContent).toBe('隐藏中文')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')

    const computerButton = Array.from(view.querySelectorAll<HTMLButtonElement>('.dict-inline-word')).find(button => button.textContent === 'computer')!
    await act(async () => { computerButton.click(); await flush() })
    expect(view.querySelector('.dict-headword')?.textContent).toBe('computer')
    expect(view.textContent).toContain('an electronic machine that stores and processes information')
    expect(view.textContent).not.toContain('计算机, 电脑')
    expect(view.querySelector<HTMLButtonElement>('.dict-zh-toggle')?.textContent).toBe('显示中文')
    expect(lookup).toHaveBeenLastCalledWith('computer', 'We use software every day.')

    const favorite = view.querySelector<HTMLButtonElement>('.dict-favorite')!
    expect(favorite.disabled).toBe(false)
    expect(favorite.textContent).toContain('收藏到生词本')
    await act(async () => { favorite.click(); await flush() })
    expect(onFavorite).toHaveBeenCalledWith('software')
    expect(view.querySelector<HTMLButtonElement>('.dict-favorite')?.textContent).toContain('已收藏')

    const back = view.querySelector<HTMLButtonElement>('.dict-back')!
    await act(async () => { back.click(); await flush() })
    expect(view.querySelector('.dict-headword')?.textContent).toBe('software')
    expect(view.textContent).toContain('programs used by a computer')
    expect(view.textContent).not.toContain('软件, 软件程序')
    expect(view.querySelector('.dict-back')).toBeNull()
  })

  it('lets a Chinese-only entry reveal its definition on demand', async () => {
    const chineseOnly = makeEntry('serendipity', {
      senses: [{
        id: 's1', index: 1, pos: 'n.', zh: '意外发现珍奇事物的能力', register: [],
        examples: [], patterns: [], relations: []
      }]
    })
    lookup.mockResolvedValueOnce(found(chineseOnly))
    await render(<DictionaryPopover query="serendipity"/>)
    expect(view.textContent).toContain('该词条暂无英文释义，中文释义可按需显示。')
    expect(view.textContent).not.toContain('意外发现珍奇事物的能力')
    const reveal = view.querySelector<HTMLButtonElement>('.dict-zh-reveal')!
    await act(async () => { reveal.click(); await flush() })
    expect(view.textContent).toContain('意外发现珍奇事物的能力')
  })

  it('guides the user to download a dictionary when none is installed', async () => {
    lookup.mockResolvedValueOnce({
      found: false, query: 'software', normalizedQuery: 'software', entries: [], suggestions: [],
      version: '', license: 'CC BY-SA 4.0', missingTextDictionary: true,
      message: '尚未安装文字词库。请先下载 Open Learner Dict 文字词库，再在设置 → 本地词典中手动导入（SQLite 文件或 ZIP）。'
    })
    await render(<DictionaryPopover query="software"/>)
    const missing = view.querySelector('.dict-missing')
    expect(missing?.textContent).toContain('尚未安装文字词库')
    expect(missing?.textContent).toContain('导入文字词库')
    const download = missing?.querySelector<HTMLButtonElement>('.dict-download-btn')!
    await act(async () => { download.click(); await flush() })
    expect(openDownloadPage).toHaveBeenCalledTimes(1)
  })

  it('keeps lookup usable when audio assets are missing', async () => {
    await render(<DictionaryPopover query="software"/>)
    const buttons = view.querySelectorAll<HTMLButtonElement>('.dict-audio-btn')
    expect(buttons.length).toBe(2)
    await act(async () => { buttons[0].click(); await flush() })
    expect(audio).toHaveBeenCalledWith({ audioKey: '\\uk\\software.mp3' })
    expect(view.querySelector('.dict-audio-message')?.textContent).toContain('离线发音资源未安装')
    expect(view.textContent).toContain('programs used by a computer')
    expect(view.querySelector('.dict-headword')?.textContent).toBe('software')
  })

  it('shows suggestions for a missing word and closes on Escape', async () => {
    const onClose = vi.fn()
    await render(<DictionaryPopover query="softw" onClose={onClose}/>)
    const notFound = view.querySelector('.dict-not-found')
    expect(notFound?.textContent).toContain('没有找到')
    const chip = Array.from(view.querySelectorAll<HTMLButtonElement>('.dict-chip')).find(button => button.textContent === 'software')!
    await act(async () => { chip.click(); await flush() })
    expect(view.querySelector('.dict-headword')?.textContent).toBe('software')
    expect(view.textContent).toContain('programs used by a computer')
    await act(async () => {
      view.querySelector('.dictionary-popover')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('marks the popover as an interactive subtitle region and closes on a window Escape even without focus inside', async () => {
    const onClose = vi.fn()
    await render(<DictionaryPopover query="software" onClose={onClose}/>)
    const popover = view.querySelector<HTMLElement>('.dictionary-popover')!
    expect(popover.hasAttribute('data-dictionary-interactive')).toBe(true)
    expect(popover.hasAttribute('data-subtitle-interactive')).toBe(true)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps phrase selections inside one source unit and strips line numbers and labels', () => {
    const host = document.createElement('div')
    host.innerHTML = '<section class="transcript"><p class="unit"><b>陪练</b>Please <button class="vt-word">take</button> <button class="vt-word">off</button><button class="vt-line-number">7</button> your coat.</p><p class="unit">Selecting across <span>sentences</span> is ignored.</p></section>'
    document.body.appendChild(host)
    const container = host.querySelector<HTMLElement>('.transcript')!
    const units = host.querySelectorAll<HTMLElement>('.unit')
    const firstText = units[0].childNodes[1] // text node "Please "
    const tail = units[0].lastChild! // text node " your coat."
    const select = (startNode: Node, startOffset: number, endNode: Node, endOffset: number) => {
      const range = document.createRange()
      range.setStart(startNode, startOffset)
      range.setEnd(endNode, endOffset)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
    }
    select(firstText, 0, tail, tail.textContent!.length)
    const selected = readSelectedSelection(container, '.unit')
    expect(selected?.text).toBe('Please take off your coat.')
    expect(selected?.unit).toBe(units[0])

    const secondText = units[1].querySelector('span')!.firstChild!
    select(firstText, 0, secondText, 4)
    expect(readSelectedSelection(container, '.unit')).toBeUndefined()

    window.getSelection()?.removeAllRanges()
    expect(readSelectedSelection(container, '.unit')).toBeUndefined()
    host.remove()
  })
})
