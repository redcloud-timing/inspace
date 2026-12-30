import { posix } from 'node:path'
import { SaxesParser } from 'saxes'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import * as yauzl from 'yauzl'

type HtmlNode = DefaultTreeAdapterMap['node']
type Resource = { name: string; type: string; properties: string }
type Section = { title: string; paragraphs: string[] }
const clean = (text: string) => text.replace(/\s+/gu, ' ').trim()
const local = (name: string) => name.split(':').pop()!.toLowerCase()

// Metadata is XML. Never resolve external resources or substitute custom entities.
function xml(text: string, open: (name: string, attrs: Record<string, string>) => void,
  close?: (name: string, value: string) => void) {
  const parser = new SaxesParser()
  let value = '', count = 0
  parser.on('doctype', d => { if (d.includes('[')) throw new Error('不支持自定义 XML 实体。') })
  parser.on('opentag', tag => {
    if (++count > 50000) throw new Error('EPUB 目录过大。')
    value = ''
    open(local(tag.name), tag.attributes)
  })
  parser.on('text', t => { value += t })
  parser.on('cdata', t => { value += t })
  parser.on('closetag', tag => { close?.(local(tag.name), clean(value)); value = '' })
  parser.write(text).close()
}

function resolvePath(base: string, href: string) {
  const [path, anchor = ''] = href.split('#')
  const decoded = decodeURIComponent(path.split('?')[0])
  if (/[:\\\0]|^\//.test(decoded)) return
  const name = decoded ? posix.join(posix.dirname(base), decoded) : base
  if (name === '..' || name.startsWith('../')) return
  return { name, anchor: decodeURIComponent(anchor) }
}

async function archive(buffer: Buffer) {
  const zip = await new Promise<yauzl.ZipFile>((ok, fail) => yauzl.fromBuffer(buffer, {
    lazyEntries: true, strictFileNames: true, validateEntrySizes: true, autoClose: false
  }, (err, file) => err ? fail(err) : ok(file)))
  const files = new Map<string, yauzl.Entry>()
  let total = 0, expanded = 0
  await new Promise<void>((ok, fail) => {
    zip.on('error', fail)
    zip.on('end', ok)
    zip.on('entry', (entry: yauzl.Entry) => {
      const name = entry.fileName
      total += entry.uncompressedSize
      if (files.size >= 12000 || total > 512 * 1024 * 1024) return fail(new Error('EPUB 展开后过大或文件过多。'))
      if (files.has(name) || (entry.generalPurposeBitFlag & 1) || name.includes('\0')) return fail(new Error('EPUB 存在重复或加密文件。'))
      files.set(name, entry)
      zip.readEntry()
    })
    zip.readEntry()
  })
  const read = async (name: string) => {
    const entry = files.get(name)
    if (!entry) throw new Error('EPUB 缺少目录或正文文件。')
    if (entry.uncompressedSize > 8 * 1024 * 1024) throw new Error('EPUB 单个文本文件超过 8 MB。')
    const stream = await new Promise<import('node:stream').Readable>((ok, fail) => zip.openReadStream(entry, (err, s) => err ? fail(err) : ok(s)))
    let size = 0
    const chunks: Buffer[] = []
    for await (const chunk of stream) {
      size += chunk.length
      expanded += chunk.length
      if (size > entry.uncompressedSize || expanded > 32 * 1024 * 1024) throw new Error('EPUB 解析文字超过限制。')
      chunks.push(chunk)
    }
    if (size !== entry.uncompressedSize) throw new Error('EPUB 文件不完整。')
    const bytes = Buffer.concat(chunks)
    const encoding = bytes[0] === 255 ? 'utf-16le' : bytes[0] === 254 ? 'utf-16be' : 'utf-8'
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  }
  return { files, read, close: () => zip.close() }
}

const ignored = new Set(['head', 'script', 'style', 'template', 'nav', 'noscript', 'svg', 'audio', 'video', 'iframe', 'rt', 'rp'])
const blocks = new Set(['p', 'div', 'li', 'blockquote', 'article', 'section', 'aside', 'dt', 'dd', 'pre', 'br', 'tr', 'figcaption', 'hr'])
function walk(node: HtmlNode, element: (name: string, attrs: Record<string, string>) => boolean,
  finish: (name: string) => void, text: (s: string) => void, depth = 0) {
  if (depth > 160) throw new Error('EPUB 正文嵌套过深。')
  if ('value' in node) { text(node.value); return }
  const name = 'tagName' in node ? local(node.tagName) : ''
  if ('attrs' in node && !element(name, Object.fromEntries(node.attrs.map(x => [x.name, x.value])))) return
  if ('childNodes' in node) for (const child of node.childNodes) walk(child, element, finish, text, depth + 1)
  finish(name)
}

function sections(source: string, titles: Map<string, string>) {
  const result: Section[] = []
  let section: Section = { title: titles.get('') ?? '', paragraphs: [] }
  let line = '', heading = false
  function flush() {
    const t = clean(line)
    line = ''
    if (t && !heading) section.paragraphs.push(t)
    if (t && heading && !section.title) section.title = t
  }
  function start(title: string) {
    flush()
    if (section.paragraphs.length) {
      result.push(section)
      section = { title, paragraphs: [] }
    } else if (title) section.title = title
  }
  walk(parse(source), (name, attrs) => {
    if (ignored.has(name) || 'hidden' in attrs || attrs['aria-hidden'] === 'true' ||
      /\b(?:footnote|endnote|noteref|pagebreak|toc)\b/.test(attrs['epub:type'] ?? '')) return false
    const anchor = attrs.id || attrs.name
    if (anchor && titles.has(anchor)) start(titles.get(anchor)!)
    if (/^h[1-6]$/.test(name)) {
      if (name === 'h1' || name === 'h2') start('')
      else flush()
      heading = true
    }
    if (blocks.has(name)) flush()
    if (name === 'td' || name === 'th') line += ' '
    return true
  }, name => {
    if (blocks.has(name)) flush()
    if (/^h[1-6]$/.test(name)) { flush(); heading = false }
  }, t => { line += t })
  flush()
  if (section.paragraphs.length) result.push(section)
  return result
}

export async function extractEpub(buffer: Buffer, accept: (section: Section) => Promise<void>) {
  const { files, read, close } = await archive(buffer)
  try {
    let opf = '', title = '', author = '', toc = ''
    xml(await read('META-INF/container.xml'), (tag, a) => { if (tag === 'rootfile') opf ||= a['full-path'] })
    const items = new Map<string, Resource>(), spine: string[] = []
    xml(await read(opf), (tag, a) => {
      if (tag === 'item') {
        const path = resolvePath(opf, a.href)
        if (path) items.set(a.id, { name: path.name, type: a['media-type'], properties: a.properties ?? '' })
      }
      if (tag === 'spine') toc = a.toc
      if (tag === 'itemref' && a.linear !== 'no') spine.push(a.idref)
    }, (tag, t) => {
      if (tag === 'title') title ||= t
      if (tag === 'creator') author ||= t
    })
    const encrypted = new Set<string>()
    if (files.has('META-INF/encryption.xml')) xml(await read('META-INF/encryption.xml'), (tag, a) => {
      if (tag === 'cipherreference' && a.URI) encrypted.add(resolvePath('', a.URI)?.name ?? '')
    })
    const navigation = [...items.values()].find(r => /\bnav\b/.test(r.properties))
    const ncx = items.get(toc) ?? [...items.values()].find(r => r.type === 'application/x-dtbncx+xml')
    const labels = new Map<string, Map<string, string>>()
    function label(base: string, href: string, text: string) {
      const path = resolvePath(base, href)
      if (!path || !clean(text)) return
      const map = labels.get(path.name) ?? new Map()
      if (!map.has(path.anchor)) map.set(path.anchor, clean(text))
      labels.set(path.name, map)
    }
    if (navigation && files.has(navigation.name)) {
      let href = '', text = ''
      walk(parse(await read(navigation.name)), (tag, attrs) => {
        if (tag === 'nav' && attrs['epub:type'] && !attrs['epub:type'].split(/\s+/).includes('toc')) return false
        if (tag === 'a') { href = attrs.href; text = '' }
        return true
      }, tag => { if (tag === 'a' && href) { label(navigation.name, href, text); href = '' } }, t => { if (href) text += t })
    } else if (ncx && files.has(ncx.name)) {
      let text = ''
      xml(await read(ncx.name), (tag, a) => {
        if (tag === 'content' && a.src) label(ncx.name, a.src, text)
      }, (tag, t) => { if (tag === 'text') text = t })
    }
    let count = 0
    for (const id of spine) {
      const item = items.get(id)
      if (!item) throw new Error('EPUB 阅读顺序引用了不存在的正文。')
      if (item === navigation || !/^(application\/xhtml\+xml|text\/html)$/.test(item.type)) continue
      if (encrypted.has(item.name)) throw new Error('暂不支持正文加密或受 DRM 保护的 EPUB。')
      const parts = sections(await read(item.name), labels.get(item.name) ?? new Map())
      for (const part of parts) {
        if (++count > 4000) throw new Error('EPUB 章节过多。')
        await accept(part)
      }
    }
    if (!count) throw new Error('这本书没有可读取的文字，请选择带正文的 EPUB。')
    return { title, author }
  } finally { close() }
}
