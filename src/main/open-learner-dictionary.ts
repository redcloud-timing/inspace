import { createHash } from 'node:crypto'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type {
  DictionaryCollocation,
  DictionaryEntry,
  DictionaryEntryAudio,
  DictionaryExample,
  DictionaryLookupResponse,
  DictionaryProperName,
  DictionarySense,
  DictionarySynonymGroup,
  DictionaryUsageNote
} from '../shared/dictionary'

const MAX_RESULTS = 4
const MAX_SUGGESTIONS = 8
const ENTRY_LAYER_ORDER: Record<string, number> = { core: 0, phrase: 1, collocation: 2, gloss: 3, proper: 4, inflection: 5 }

type Row = Record<string, unknown>

export function normalizeDictionaryQuery(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .toLowerCase()
    .trim()
}

export function dictionaryQueryCandidates(normalized: string): string[] {
  const candidates = [normalized]
  const add = (value: string) => { if (value && !candidates.includes(value)) candidates.push(value) }
  if (normalized.includes('-')) add(normalized.replace(/-/g, ' '))
  if (normalized.includes(' ')) add(normalized.replace(/ /g, '-'))
  if (normalized.includes("'")) add(normalized.replace(/'/g, ''))
  if (normalized.endsWith("'s") && normalized.length > 3) add(normalized.slice(0, -2))
  return candidates
}

function audioSlug(text: string): string {
  return text.toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

export function exampleAudioKey(text: string): string {
  return `\\ex\\${createHash('sha1').update(text.trim()).digest('hex').slice(0, 12)}.mp3`
}

export function collocationAudioKey(text: string): string {
  return `\\col\\${createHash('sha1').update(text.trim()).digest('hex').slice(0, 12)}.mp3`
}

export function wordAudioKeys(word: string, layer: string, id: string): DictionaryEntryAudio | undefined {
  const accents = [['uk', '\\uk\\'], ['us', '\\us\\']] as const
  const result: DictionaryEntryAudio = {}
  const slug = audioSlug(word)
  for (const [accent, prefix] of accents) {
    if (layer === 'phrase') {
      if (/^ph_[a-z0-9-]+$/.test(id)) result[accent] = `${prefix}${id}.mp3`
      continue
    }
    if (!slug) continue
    result[accent] = `${prefix}${slug}.mp3`
  }
  return result.uk || result.us ? result : undefined
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value.trim()) return fallback
  try {
    const parsed = JSON.parse(value) as unknown
    return (parsed ?? fallback) as T
  } catch {
    return fallback
  }
}

function stringArray(value: unknown): string[] {
  const parsed = parseJson<unknown>(value, [])
  if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  if (typeof value === 'string' && value.trim()) return value.split(/[,，]/).map(item => item.trim()).filter(Boolean)
  return []
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function requiredText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * Read-only query layer over the official open-learner-dict SQLite file.
 * The connection and prepared statements are opened lazily on the first lookup;
 * no table is loaded wholesale into memory.
 */
export class OpenLearnerDictionary {
  private db?: DatabaseSync
  private statements = new Map<string, StatementSync>()
  private metaCache?: Record<string, string>

  constructor(readonly databasePath: string) {}

  private connection(): DatabaseSync {
    if (!this.db) this.db = new DatabaseSync(this.databasePath, { readOnly: true })
    return this.db
  }

  private all(sql: string, ...params: Array<string | number | null>): Row[] {
    let statement = this.statements.get(sql)
    if (!statement) { statement = this.connection().prepare(sql); this.statements.set(sql, statement) }
    return statement.all(...params) as Row[]
  }

  private one(sql: string, ...params: Array<string | number | null>): Row | undefined {
    return this.all(sql, ...params)[0]
  }

  meta(): Record<string, string> {
    if (!this.metaCache) {
      const result: Record<string, string> = {}
      for (const row of this.all('SELECT key, value FROM meta')) result[requiredText(row.key)] = requiredText(row.value)
      this.metaCache = result
    }
    return this.metaCache
  }

  close(): void {
    this.statements.clear()
    this.db?.close()
    this.db = undefined
    this.metaCache = undefined
  }

  lookup(raw: string): DictionaryLookupResponse {
    const query = raw.trim()
    const normalized = normalizeDictionaryQuery(raw)
    const base = { query, normalizedQuery: normalized, version: this.meta().version, license: this.meta().license }
    if (!normalized) {
      return { ...base, found: false, entries: [], suggestions: [], message: '请输入要查询的单词或短语。' }
    }

    const candidates = dictionaryQueryCandidates(normalized)
    const lookups: Array<{ key: string; layer: string; id: string }> = []
    for (const key of candidates) {
      const rows = this.all('SELECT key, layer, id FROM lookup WHERE key = ?', key)
      for (const row of rows) {
        const item = { key: requiredText(row.key), layer: requiredText(row.layer), id: requiredText(row.id) }
        if (!lookups.some(existing => existing.layer === item.layer && existing.id === item.id)) lookups.push(item)
      }
      if (lookups.some(item => item.layer !== 'inflection')) break
    }

    // Direct word/phrase fallback for rows that exist in the data tables but were not
    // present in the lookup index (never truncates a word).
    if (!lookups.length) {
      for (const key of candidates) {
        const entry = this.one('SELECT id, layer FROM entries WHERE word = ? COLLATE NOCASE LIMIT 1', key)
        if (entry) { lookups.push({ key, layer: requiredText(entry.layer), id: requiredText(entry.id) }); break }
        const phrase = this.one('SELECT id FROM phrases WHERE phrase = ? COLLATE NOCASE LIMIT 1', key)
        if (phrase) { lookups.push({ key, layer: 'phrase', id: requiredText(phrase.id) }); break }
        const collocation = this.one('SELECT id FROM collocations WHERE collocation = ? COLLATE NOCASE LIMIT 1', key)
        if (collocation) { lookups.push({ key, layer: 'collocation', id: requiredText(collocation.id) }); break }
        const proper = this.one('SELECT id FROM proper WHERE word = ? COLLATE NOCASE LIMIT 1', key)
        if (proper) { lookups.push({ key, layer: 'proper', id: requiredText(proper.id) }); break }
      }
    }

    lookups.sort((a, b) =>
      (ENTRY_LAYER_ORDER[a.layer] ?? 9) - (ENTRY_LAYER_ORDER[b.layer] ?? 9) || a.key.localeCompare(b.key) || a.id.localeCompare(b.id)
    )

    const entries: DictionaryEntry[] = []
    for (const item of lookups) {
      const entry = item.layer === 'inflection'
        ? this.buildInflectionEntry(item.key, item.id, normalized)
        : this.buildEntry(item.layer, item.id, item.key, normalized)
      if (entry) entries.push(entry)
      if (entries.length >= MAX_RESULTS) break
    }

    if (!entries.length) {
      return {
        ...base,
        found: false,
        entries: [],
        suggestions: this.suggestions(normalized),
        message: '本地词典中没有找到这个词条。请检查拼写，或试试下面的候选词。'
      }
    }
    return { ...base, found: true, entries, suggestions: [] }
  }

  private suggestions(normalized: string): string[] {
    const prefixes = new Set<string>()
    if (normalized.length >= 1) prefixes.add(normalized)
    if (normalized.length > 2) prefixes.add(normalized.slice(0, -1))
    if (normalized.includes(' ')) {
      const last = normalized.split(' ').pop()
      if (last && last.length > 1) prefixes.add(last)
    }
    const seen = new Set<string>()
    for (const prefix of prefixes) {
      const upper = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
      const rows = this.all(
        'SELECT DISTINCT key FROM lookup WHERE key >= ? AND key < ? AND key != ? ORDER BY length(key), key LIMIT ?',
        prefix, upper, normalized, MAX_SUGGESTIONS
      )
      for (const row of rows) {
        const key = requiredText(row.key)
        if (key && !seen.has(key)) seen.add(key)
        if (seen.size >= MAX_SUGGESTIONS) return [...seen]
      }
    }
    return [...seen]
  }

  private inflectionTypes(form: string, lemma: string): string[] {
    const rows = this.all('SELECT types FROM inflections WHERE form = ? COLLATE NOCASE AND lemma = ? COLLATE NOCASE', form, lemma)
    const types = new Set<string>()
    for (const row of rows) for (const value of stringArray(typeof row.types === 'string' ? JSON.stringify(row.types.split(',').map(item => item.trim())) : row.types)) types.add(value)
    return [...types]
  }

  private buildInflectionEntry(form: string, lemmaId: string, normalized: string): DictionaryEntry | undefined {
    const row = this.one('SELECT * FROM entries WHERE id = ?', lemmaId)
    if (!row) return undefined
    const entry = this.buildEntryRow(row, 'inflection', form)
    if (!entry) return undefined
    entry.matchType = 'inflection'
    entry.matchedForm = normalized.includes(' ') ? form : normalized
    entry.inflectionTypes = this.inflectionTypes(form, requiredText(row.word))
    entry.lemma = requiredText(row.word)
    return entry
  }

  private buildEntry(layer: string, id: string, key: string, normalized: string): DictionaryEntry | undefined {
    if (layer === 'core' || layer === 'gloss') {
      const row = this.one('SELECT * FROM entries WHERE id = ?', id)
      if (!row) return undefined
      const entry = this.buildEntryRow(row, layer, key)
      if (!entry) return undefined
      const matches = normalizeDictionaryQuery(requiredText(row.word)) === normalized || dictionaryQueryCandidates(normalized).includes(normalizeDictionaryQuery(requiredText(row.word)))
      entry.matchType = matches ? 'exact' : 'alias'
      return entry
    }
    if (layer === 'phrase') return this.buildPhraseEntry(id, normalized)
    if (layer === 'collocation') return this.buildCollocationEntry(id, normalized)
    if (layer === 'proper') return this.buildProperEntry(id, normalized)
    return undefined
  }

  private buildEntryRow(row: Row, layer: string, key: string): DictionaryEntry | undefined {
    const id = requiredText(row.id)
    const word = requiredText(row.word)
    const senses = this.sensesForEntry(id)
    const synonymRows = this.all('SELECT group_id FROM synonym_items WHERE entry_id = ? ORDER BY group_id', id)
    const synonyms: DictionarySynonymGroup[] = []
    for (const groupRow of synonymRows) {
      const groupId = requiredText(groupRow.group_id)
      const group = this.one('SELECT * FROM synonym_groups WHERE group_id = ?', groupId)
      if (!group) continue
      const items = this.all('SELECT * FROM synonym_items WHERE group_id = ? ORDER BY idx', groupId).map(item => ({
        word: requiredText(item.word),
        entryId: requiredText(item.entry_id),
        nuanceZh: requiredText(item.nuance_zh),
        register: requiredText(item.register),
        collocation: requiredText(item.collocation),
        exampleEn: requiredText(item.example_en),
        exampleZh: requiredText(item.example_zh)
      }))
      synonyms.push({ id: groupId, pos: requiredText(group.pos), coreDiffZh: requiredText(group.core_diff_zh), items })
    }
    const collocations = this.collocationsForHeadword(word)
    const usageNotes: DictionaryUsageNote[] = this.all('SELECT kind, zh, zh_hant FROM usage_notes WHERE entry_id = ? ORDER BY kind', id).map(note => ({
      kind: requiredText(note.kind), zh: requiredText(note.zh), zhHant: text(note.zh_hant)
    }))
    return {
      id, word, layer: layer === 'gloss' ? 'gloss' : 'core',
      matchType: 'exact', inflectionTypes: [],
      ipaUs: text(row.ipa_us), ipaUk: text(row.ipa_uk), syllables: text(row.syllables),
      level: text(row.level), rank: typeof row.rank === 'number' ? row.rank : undefined, zipf: typeof row.zipf === 'number' ? row.zipf : undefined,
      examTags: stringArray(row.exam_tags), listTags: stringArray(row.list_tags),
      wordFamily: stringArray(row.word_family), spellingVariants: stringArray(row.spelling_variants),
      affixes: stringArray(row.affixes), inflections: parseJson<Record<string, string>>(row.inflections, {}),
      confidence: text(row.confidence), senses, properNames: [], synonyms, collocations, usageNotes,
      relatedCollocations: [], audio: wordAudioKeys(word, layer, id)
    }
  }

  private sensesForEntry(entryId: string): DictionarySense[] {
    return this.all('SELECT * FROM senses WHERE entry_id = ? ORDER BY idx, sense_id', entryId).map(row => {
      const senseId = requiredText(row.sense_id)
      const examples: DictionaryExample[] = this.all('SELECT en, zh, zh_hant FROM examples WHERE sense_id = ? ORDER BY idx', senseId).map(example => ({
        en: requiredText(example.en), zh: text(example.zh), zhHant: text(example.zh_hant), audioKey: exampleAudioKey(requiredText(example.en))
      }))
      return {
        id: senseId, index: typeof row.idx === 'number' ? row.idx : 0, pos: text(row.pos), zh: text(row.zh), zhHant: text(row.zh_hant),
        english: text(row.en_short), register: stringArray(row.register), grammarTag: text(row.grammar_tag),
        ipaUs: text(row.ipa_us), ipaUk: text(row.ipa_uk), examples,
        patterns: this.all('SELECT pattern FROM sense_patterns WHERE sense_id = ? ORDER BY idx', senseId).map(item => requiredText(item.pattern)),
        relations: this.all('SELECT type, related FROM sense_relations WHERE sense_id = ? ORDER BY type, idx', senseId).map(item => ({ type: requiredText(item.type), word: requiredText(item.related) }))
      }
    })
  }

  private collocationsForHeadword(headword: string): DictionaryCollocation[] {
    return this.all(
      'SELECT c.* FROM collocations c JOIN collocation_headwords h ON h.collocation_id = c.id WHERE h.headword = ? ORDER BY c.id',
      headword.toLowerCase()
    ).map(row => ({
      id: requiredText(row.id), text: requiredText(row.collocation), pattern: text(row.pattern),
      zh: text(row.zh), zhHant: text(row.zh_hant), confidence: text(row.confidence)
    }))
  }

  private buildPhraseEntry(id: string, normalized: string): DictionaryEntry | undefined {
    const row = this.one('SELECT * FROM phrases WHERE id = ?', id)
    if (!row) return undefined
    const phrase = requiredText(row.phrase)
    const senses: DictionarySense[] = this.all('SELECT * FROM phrase_senses WHERE phrase_id = ? ORDER BY idx', id).map(sense => {
      const senseId = requiredText(sense.sense_id)
      return {
        id: senseId, index: typeof sense.idx === 'number' ? sense.idx : 0, pos: text(sense.pos), zh: text(sense.zh), zhHant: text(sense.zh_hant),
        english: text(sense.en_short), register: stringArray(sense.register),
        examples: this.all('SELECT en, zh, zh_hant FROM examples WHERE sense_id = ? ORDER BY idx', senseId).map(example => ({
          en: requiredText(example.en), zh: text(example.zh), zhHant: text(example.zh_hant), audioKey: exampleAudioKey(requiredText(example.en))
        })),
        patterns: [], relations: []
      }
    })
    return {
      id, word: phrase, layer: 'phrase', matchType: phrase.toLowerCase() === normalized ? 'exact' : 'form',
      inflectionTypes: [], level: text(row.level), examTags: [], listTags: [], wordFamily: [], spellingVariants: [], affixes: [], inflections: {},
      confidence: text(row.confidence), senses, properNames: [], synonyms: [], collocations: [],
      usageNotes: [], relatedCollocations: [], audio: wordAudioKeys(phrase, 'phrase', id)
    }
  }

  private buildCollocationEntry(id: string, normalized: string): DictionaryEntry | undefined {
    const row = this.one('SELECT * FROM collocations WHERE id = ?', id)
    if (!row) return undefined
    const collocation = requiredText(row.collocation)
    return {
      id, word: collocation, layer: 'collocation', matchType: collocation.toLowerCase() === normalized ? 'exact' : 'form',
      inflectionTypes: [], examTags: [], listTags: [], wordFamily: [], spellingVariants: [], affixes: [], inflections: {},
      confidence: text(row.confidence),
      senses: [{
        id: `${id}.1`, index: 0, zh: text(row.zh), zhHant: text(row.zh_hant), register: [],
        patterns: text(row.pattern) ? [requiredText(row.pattern)] : [], examples: [], relations: []
      }],
      properNames: [], synonyms: [], collocations: [], usageNotes: [], relatedCollocations: [],
      audio: { uk: collocationAudioKey(collocation), us: collocationAudioKey(collocation) }
    }
  }

  private buildProperEntry(id: string, normalized: string): DictionaryEntry | undefined {
    const row = this.one('SELECT * FROM proper WHERE id = ?', id)
    if (!row) return undefined
    const word = requiredText(row.display) || requiredText(row.word)
    const properNames: DictionaryProperName[] = this.all('SELECT * FROM proper_names WHERE proper_id = ? ORDER BY idx', id).map(name => ({
      index: typeof name.idx === 'number' ? name.idx : 0, type: text(name.type), zh: text(name.zh), zhHant: text(name.zh_hant),
      note: text(name.note), noteHant: text(name.note_hant)
    }))
    return {
      id, word, layer: 'proper', matchType: normalizeDictionaryQuery(word) === normalized ? 'exact' : 'alias',
      inflectionTypes: [], zipf: typeof row.zipf === 'number' ? row.zipf : undefined,
      examTags: [], listTags: [], wordFamily: [], spellingVariants: [], affixes: [], inflections: {},
      confidence: text(row.confidence), senses: [], properNames, synonyms: [], collocations: [], usageNotes: [], relatedCollocations: []
    }
  }
}
