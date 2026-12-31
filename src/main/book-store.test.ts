import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ZipFile } from 'yazl'
import { BookStore } from './book-store'
import { splitParagraph } from './book-text'
import { locate, sentenceText, speechChunks } from '../shared/books'
import { LearningNotebook } from './learning-notebook'
import { TtsCache } from './tts-cache'

let root: string, store: BookStore
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'inspace-books-')); store = new BookStore(root) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function epub(version = 3, body = '<p>Dr. Lee paid $3.14. He <em>left</em>. Next &amp; last.</p>', encryption = '') {
  const zip = new ZipFile()
  const add = (key: string, text: string) => zip.addBuffer(Buffer.from(text), key)
  add('META-INF/container.xml', '<container><rootfiles><rootfile full-path="O/content.opf"/></rootfiles></container>')
  if (encryption) add('META-INF/encryption.xml', '<encryption><CipherReference URI="' + encryption + '"/></encryption>')
  add('O/content.opf', '<package version="' + version + '.0"><metadata><dc:title>A Book</dc:title><dc:creator>A Writer</dc:creator></metadata><manifest>' +
    '<item id="a" href="first.xhtml" media-type="application/xhtml+xml"/><item id="z" href="other%20text.xhtml" media-type="application/xhtml+xml"/>' +
    (version === 3 ? '<item id="index" href="nav.xhtml" properties="nav"/>' : '<item id="index" href="toc.ncx" media-type="application/x-dtbncx+xml"/>') +
    '</manifest><spine toc="index"><itemref idref="z"/><itemref idref="a"/></spine></package>')
  add('O/first.xhtml', '<html><body><h1>End</h1><p>Not in the first chapter.</p></body></html>')
  add('O/other text.xhtml', '<html><body><div id="one"><script>BAD</script><aside epub:type="footnote">Footnote.</aside>' + body + '</div></body></html>')
  add('O/nav.xhtml', '<nav epub:type="toc"><a href="other%20text.xhtml#one">Beginning</a></nav>')
  add('O/toc.ncx', '<ncx><navPoint><navLabel><text>Beginning</text></navLabel><content src="other%20text.xhtml#one"/></navPoint></ncx>')
  const file = join(root, 'book.epub')
  zip.end()
  await writeFile(file, zip.outputStream as import('node:stream').Readable)
  return file
}

it.each([2, 3])('reads spine and TOC in EPUB %i and persists the exact source across edits', async version => {
  const path = await epub(version, undefined, 'O/font.otf')
  const book = await store.importEpub(path)
  expect(book.author).toBe('A Writer')
  expect(book.chapters).toEqual([{ title: 'Beginning', count: 3 }, { title: 'End', count: 1 }])
  const data = store.chapter(book.id, 0)
  expect(data.paragraphs).toEqual(['Dr. Lee paid $3.14. He left. Next & last.'])
  const at = { ...book.progress, offset: data.sentences[1].offset, rate: .8, prefetch: true }
  store.progress(at)
  expect((await new BookStore(root).importEpub(path)).progress).toEqual({ ...at, sentence: 1 })
  expect(store.list()).toHaveLength(1)
  expect(store.source(at).quote).toBe('He left.')
  const merged = store.edit(book.progress, 'merge')
  expect(locate(merged, at)).toBe(0)
  const split = store.edit(book.progress, at.offset)
  expect(sentenceText(split, split.sentences[1])).toBe('He left.')
  expect(store.edit(at, 'reset')).toEqual(data)
  expect(() => store.progress({ ...at, offset: 999 })).toThrow()
  expect(() => store.chapter('../outside', 0)).toThrow()
})

it.each([
  ['Dr. Morgan paid $3.14.', 'He left.'], ['She lives in the U.S. now.', 'I live here.'],
  ['He moved to the U.S.', 'Then he left.'], ['“Are you sure?” she asked.', '“Yes.”'],
  ['J. K. Smith arrived.', '你好！'], ['See https://example.org/test.', 'Bye.']
])('preserves %s', (left, right) => {
  const text = left + ' ' + right
  const cuts = splitParagraph(text, 0).map(s => text.slice(s.offset, s.end))
  expect(cuts.join('')).toBe(text)
  expect(cuts.map(t => t.trim())).toEqual([left, right])
})

it('pages large books and splits only the speech request for one long sentence', async () => {
  const sentence = 'All the stars are shining.'
  const book = await store.importEpub(await epub(3, ('<p>' + sentence + '</p>').repeat(20001) + '<p>' + 'long '.repeat(500) + 'end.</p>'))
  expect(book.chapters.reduce((n, c) => n + c.count, 0)).toBe(20003)
  expect(book.chapters.length).toBeGreaterThan(10)
  const at = { ...book.progress, chapter: 10, paragraph: 1 }
  const text = store.source(at).quote
  expect(speechChunks(text).join(' ')).toBe(text)
  expect(speechChunks(text).every(c => c.length <= 1400)).toBe(true)
})

it('persists a multi-sentence reading unit and rejects an out-of-range end', async () => {
  const book = await store.importEpub(await epub(3, '<p>First one. Second one. Third one.</p>'))
  const data = store.chapter(book.id, 0)
  const at = { ...book.progress, offset: data.sentences[0].offset, unitEnd: 2 }
  store.progress(at)
  expect(store.list()[0].progress.unitEnd).toBe(2)
  expect(() => store.progress({ ...at, unitEnd: 99 })).toThrow(/精读单元/)
})

it('persists reader appearance and playback mode alongside the reading position', async () => {
  const book = await store.importEpub(await epub())
  const appearance = { theme: 'night' as const, font: 'sans' as const, fontSize: 25, lineHeight: 2 }
  store.progress({ ...book.progress, appearance, playback: 'loop' })
  expect(new BookStore(root).list()[0].progress).toMatchObject({ appearance, playback: 'loop' })
  expect(() => store.progress({ ...book.progress, appearance: { ...appearance, fontSize: 99 } })).toThrow()
})

it('rejects encrypted text and broken files without a partial import', async () => {
  await expect(store.importEpub(await epub(3, undefined, 'O/other%20text.xhtml'))).rejects.toThrow(/加密/)
  const file = join(root, 'bad.epub')
  await writeFile(file, 'bad file')
  await expect(store.importEpub(file)).rejects.toThrow(/EPUB/)
  expect(store.list()).toEqual([])
})

it('retains one card per source without preparing online audio on save or review', async () => {
  const book = await store.importEpub(await epub())
  const source = store.source(book.progress)
  const notebook = new LearningNotebook(root)
  const synth = vi.fn()
  const cache = new TtsCache(join(root, 'audio'), synth)
  notebook.onCardsChanged = cards => cache.prepareCards(cards)
  const card = notebook.captureBook(source, 'paid')
  expect(notebook.captureBook(source, 'paid').id).toBe(card.id)
  expect(() => notebook.captureBook(source, 'wrong')).toThrow()
  store.remove(book.id)
  const saved = new LearningNotebook(root).view([]).cards[0]
  expect(saved.bookSource).toEqual(source)
  cache.prepareCards([saved])
  await new Promise(ok => setTimeout(ok, 40))
  expect(synth).not.toHaveBeenCalled()
  cache.dispose()
})
