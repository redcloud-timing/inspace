import { type BookChapter, type BookEdit, type BookSentence } from '../shared/books'

const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' })
function continues(before: string, after: string) {
  if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Rev|Capt|Gen|Lt|Col|Sgt|St|Mt|vs|e\.g|i\.e)\.$/i.test(before)) return true
  if (/(?:^|\s)[A-Z]\.$/.test(before) && /^[A-Z]/.test(after)) return true
  if (/(?:[a-z]\.){2,}$/i.test(before) && /^[a-z]/.test(after)) return true
  return /[!?…]”$|[!?…]["’']$/.test(before) &&
    /^(?:(?:she|he|they|I|we|you|it|[A-Z][\p{L}'-]+)\s+(?:asked|said|replied|cried|shouted|whispered|added|muttered|answered|called|exclaimed|wondered)\b|(?:said|asked|replied)\s)/u.test(after)
}

export function splitParagraph(text: string, paragraph: number): BookSentence[] {
  const parts: BookSentence[] = []
  let offset = 0
  for (const { index, segment } of segmenter.segment(text)) {
    const end = index + segment.length
    if (end < text.length && continues(text.slice(Math.max(offset, end - 80), end).trimEnd(), text.slice(end, end + 100).trimStart())) continue
    if (!text.slice(offset, end).trim()) continue
    parts.push({ paragraph, offset, end })
    offset = end
  }
  if (parts.length) parts[parts.length - 1].end = text.length
  return parts
}

export function validateChapter(chapter: BookChapter) {
  let p = 0, cursor = 0
  for (const { paragraph, offset, end } of chapter.sentences) {
    const text = chapter.paragraphs[p]
    if (paragraph !== p || offset !== cursor || !text || end > text.length || !text.slice(offset, end).trim()) throw new Error('书籍句子位置不完整。')
    cursor = end
    if (end === text.length) { p++; cursor = 0 }
  }
  if (p !== chapter.paragraphs.length) throw new Error('书籍正文不完整。')
  return chapter
}

export function editChapter(chapter: BookChapter, index: number, change: BookEdit) {
  const sentences = chapter.sentences.slice()
  const s = sentences[index], text = chapter.paragraphs[s.paragraph]
  if (change === 'reset') {
    const start = sentences.findIndex(x => x.paragraph === s.paragraph)
    const count = sentences.filter(x => x.paragraph === s.paragraph).length
    return validateChapter({ ...chapter, sentences: [...sentences.slice(0, start), ...splitParagraph(text, s.paragraph), ...sentences.slice(start + count)] })
  }
  if (change === 'merge') {
    const next = sentences[index + 1]
    if (next?.paragraph !== s.paragraph) throw new Error('只能合并同一段的句子。')
    sentences.splice(index, 2, { ...s, end: next.end })
  } else {
    if (change <= s.offset || change >= s.end || graphemes.segment(text).containing(change)?.index !== change ||
      !text.slice(s.offset, change).trim() || !text.slice(change, s.end).trim()) throw new Error('请选择句子中间的分隔位置。')
    sentences.splice(index, 1, { ...s, end: change }, { ...s, offset: change })
  }
  return validateChapter({ ...chapter, sentences })
}
