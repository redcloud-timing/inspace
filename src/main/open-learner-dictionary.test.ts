import { afterEach, describe, expect, it } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DictionaryManager } from './dictionary-manager'
import { MddReader } from './mdd-reader'
import {
  OpenLearnerDictionary, collocationAudioKey, dictionaryQueryCandidates, exampleAudioKey,
  normalizeDictionaryQuery, wordAudioKeys
} from './open-learner-dictionary'

const temporaryDirs: string[] = []
function temporaryDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'inspace-dictionary-test-'))
  temporaryDirs.push(dir)
  return dir
}
afterEach(() => { while (temporaryDirs.length) rmSync(temporaryDirs.pop()!, { recursive: true, force: true }) })

describe('dictionary query helpers', () => {
  it('normalizes case, surrounding punctuation, whitespace and typographic punctuation', () => {
    expect(normalizeDictionaryQuery('  Running! ')).toBe('running')
    expect(normalizeDictionaryQuery('“Take  OFF.”')).toBe('take off')
    expect(normalizeDictionaryQuery('don’t')).toBe("don't")
    expect(normalizeDictionaryQuery('well—known')).toBe('well-known')
    expect(normalizeDictionaryQuery('  ...  ')).toBe('')
  })

  it('builds phrase punctuation and possessive candidates without truncating words', () => {
    expect(dictionaryQueryCandidates('take off')).toEqual(['take off', 'take-off'])
    expect(dictionaryQueryCandidates('ice-box')).toEqual(['ice-box', 'ice box'])
    expect(dictionaryQueryCandidates("children's")).toEqual(["children's", 'childrens', 'children'])
  })

  it('derives audio keys from the official naming scheme', () => {
    expect(wordAudioKeys("Don't", 'core', 'e_1')).toEqual({ uk: '\\uk\\dont.mp3', us: '\\us\\dont.mp3' })
    expect(wordAudioKeys('take off', 'phrase', 'ph_take-off')).toEqual({ uk: '\\uk\\ph_take-off.mp3', us: '\\us\\ph_take-off.mp3' })
    expect(wordAudioKeys('not indexed phrase', 'phrase', '123')).toBeUndefined()
    expect(wordAudioKeys('!!!', 'gloss', 'x')).toBeUndefined()
    expect(exampleAudioKey(' Hello world. ')).toMatch(/^\\ex\\[0-9a-f]{12}\.mp3$/)
    expect(collocationAudioKey('Hello world.')).toMatch(/^\\col\\[0-9a-f]{12}\.mp3$/)
  })
})

describe('DictionaryManager without installed assets', () => {
  it('reports missing text/audio resources without throwing and keeps lookup independent from audio', () => {
    const manager = new DictionaryManager({ dataDir: temporaryDir() })
    const lookup = manager.lookup('software')
    expect(lookup.found).toBe(false)
    expect(lookup.entries).toEqual([])
    expect(lookup.message).toContain('尚未安装文字词库')
    expect(lookup.attribution).toContain('Open Learner Dict')

    const status = manager.status()
    expect(status.text.installed).toBe(false)
    expect(status.audio.installed).toBe(false)
    expect(status.examples.installed).toBe(false)
    expect(status.license).toBe('CC BY-SA 4.0')

    expect(manager.audio({ audioKey: '\\uk\\software.mp3' })).toMatchObject({ found: false })
    expect(manager.audio({ audioKey: '\\uk\\software.mp3' }).message).toContain('未安装')
    expect(manager.audio({ audioKey: '../outside.mp3' }).message).toContain('无效')
    expect(manager.audio({ audioKey: '' }).found).toBe(false)
    manager.close()
  })

  it('rejects invalid imports and removes only known asset files', async () => {
    const dir = temporaryDir()
    const badText = join(dir, 'bad.sqlite')
    writeFileSync(badText, 'not a sqlite database')
    const manager = new DictionaryManager({ dataDir: dir })
    await expect(manager.importAsset('text', join(dir, 'missing.sqlite'))).rejects.toThrow('不存在')
    await expect(manager.importAsset('text', badText)).rejects.toThrow('不是有效的 Open Learner Dict 文字词库')
    await expect(manager.importAsset('audio', badText)).rejects.toThrow('离线音频 MDD')
    const status = manager.removeAsset('text')
    expect(status.text.installed).toBe(false)
    manager.close()
  })
})

function createSyntheticDictionary(path: string, options: { version?: string; includeSynonyms?: boolean; omitTable?: string } = {}): void {
  const db = new DatabaseSync(path)
  const tables: Record<string, string> = {
    meta: 'key TEXT PRIMARY KEY, value TEXT',
    lookup: 'key TEXT, layer TEXT, id TEXT',
    entries: 'id TEXT PRIMARY KEY, word TEXT, layer TEXT, ipa_us TEXT, ipa_uk TEXT, syllables TEXT, level TEXT, rank INTEGER, zipf REAL, exam_tags TEXT, list_tags TEXT, word_family TEXT, spelling_variants TEXT, affixes TEXT, inflections TEXT, confidence TEXT',
    senses: 'sense_id TEXT PRIMARY KEY, entry_id TEXT, idx INTEGER, pos TEXT, zh TEXT, zh_hant TEXT, en_short TEXT, register TEXT, ipa_us TEXT, ipa_uk TEXT, grammar_tag TEXT',
    examples: 'sense_id TEXT, idx INTEGER, en TEXT, zh TEXT, zh_hant TEXT',
    sense_patterns: 'sense_id TEXT, idx INTEGER, pattern TEXT',
    sense_relations: 'sense_id TEXT, type TEXT, idx INTEGER, related TEXT',
    inflections: 'form TEXT, lemma TEXT, types TEXT, is_headword INTEGER',
    collocations: 'id TEXT PRIMARY KEY, collocation TEXT, pattern TEXT, zh TEXT, zh_hant TEXT, confidence TEXT',
    collocation_headwords: 'collocation_id TEXT, headword TEXT',
    usage_notes: 'entry_id TEXT, kind TEXT, zh TEXT, zh_hant TEXT',
    phrases: 'id TEXT PRIMARY KEY, phrase TEXT, type TEXT, level TEXT, kid_safe INTEGER, confidence TEXT',
    phrase_senses: 'sense_id TEXT PRIMARY KEY, phrase_id TEXT, idx INTEGER, pos TEXT, zh TEXT, zh_hant TEXT, en_short TEXT, register TEXT',
    proper: 'id TEXT PRIMARY KEY, word TEXT, display TEXT, zipf REAL, also_common INTEGER, confidence TEXT',
    proper_names: 'proper_id TEXT, idx INTEGER, type TEXT, zh TEXT, zh_hant TEXT, note TEXT, note_hant TEXT'
  }
  if (options.includeSynonyms) {
    tables.synonym_groups = 'group_id TEXT PRIMARY KEY, pos TEXT, core_diff_zh TEXT'
    tables.synonym_items = 'group_id TEXT, idx INTEGER, word TEXT, entry_id TEXT, nuance_zh TEXT, register TEXT, collocation TEXT, example_en TEXT, example_zh TEXT'
  }
  try {
    for (const [name, columns] of Object.entries(tables)) {
      if (name === options.omitTable) continue
      db.exec(`CREATE TABLE ${name} (${columns})`)
    }
    const insertMeta = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)')
    insertMeta.run('version', options.version ?? '1.1.0')
    insertMeta.run('core', '1')
    insertMeta.run('gloss', '0')
    insertMeta.run('license', 'CC BY-SA 4.0')
    if (options.omitTable !== 'entries') db.exec("INSERT INTO entries(id, word, layer) VALUES ('e_software', 'software', 'core')")
    if (options.omitTable !== 'lookup') db.exec("INSERT INTO lookup(key, layer, id) VALUES ('software', 'core', 'e_software')")
    if (options.omitTable !== 'senses') {
      db.exec("INSERT INTO senses(sense_id, entry_id, idx, pos, zh, en_short, register) VALUES ('s1', 'e_software', 1, 'n.', '软件', 'programs used by a computer', '[]')")
    }
    if (options.includeSynonyms) {
      db.exec("INSERT INTO synonym_groups(group_id, pos, core_diff_zh) VALUES ('g1', 'n.', 'software 指软件，program 可指单个程序。')")
      db.exec("INSERT INTO synonym_items(group_id, idx, word, entry_id, nuance_zh, register, collocation, example_en, example_zh) VALUES ('g1', 1, 'program', 'e_software', '程序', '通用', '', 'a computer program', '计算机程序')")
    }
  } finally { db.close() }
}

describe('schema compatibility for Open Learner Dict dictionaries', () => {
  it('accepts a 1.1 dictionary without synonym tables and keeps lookups working', async () => {
    const dir = temporaryDir()
    const path = join(dir, 'open-learner-dict-1.1.sqlite')
    createSyntheticDictionary(path, { version: '1.1.0' })
    const dictionary = new OpenLearnerDictionary(path)
    try {
      expect(dictionary.validateSchema()).toEqual({ version: '1.1.0', synonymSupport: false })
      const result = dictionary.lookup('software')
      expect(result.found).toBe(true)
      expect(result.entries[0].senses[0]).toMatchObject({ zh: '软件', english: 'programs used by a computer' })
      expect(result.entries[0].synonyms).toEqual([])
    } finally { dictionary.close() }

    const manager = new DictionaryManager({ dataDir: dir })
    try {
      const imported = await manager.importAsset('text', path)
      expect(imported.status.text).toMatchObject({ installed: true, version: '1.1.0', entryCount: 1 })
      expect(manager.lookup('software').found).toBe(true)
    } finally { manager.close() }
  })

  it('loads synonym groups from a 1.2 dictionary', () => {
    const path = join(temporaryDir(), 'open-learner-dict-1.2.sqlite')
    createSyntheticDictionary(path, { version: '1.2.0', includeSynonyms: true })
    const dictionary = new OpenLearnerDictionary(path)
    try {
      expect(dictionary.validateSchema()).toEqual({ version: '1.2.0', synonymSupport: true })
      const entry = dictionary.lookup('software').entries[0]
      expect(entry.synonyms).toHaveLength(1)
      expect(entry.synonyms[0]).toMatchObject({ id: 'g1', coreDiffZh: 'software 指软件，program 可指单个程序。' })
      expect(entry.synonyms[0].items[0]).toMatchObject({ word: 'program', nuanceZh: '程序' })
    } finally { dictionary.close() }
  })

  it('rejects versions older than 1.1 and dictionaries with missing required tables', async () => {
    const dir = temporaryDir()
    const oldPath = join(dir, 'old.sqlite')
    createSyntheticDictionary(oldPath, { version: '1.0.0' })
    const oldDictionary = new OpenLearnerDictionary(oldPath)
    try {
      expect(() => oldDictionary.validateSchema()).toThrow('需要 Open Learner Dict 1.1.0 或更高版本')
    } finally { oldDictionary.close() }
    const manager = new DictionaryManager({ dataDir: dir })
    try {
      await expect(manager.importAsset('text', oldPath)).rejects.toThrow('不是有效的 Open Learner Dict 文字词库')
    } finally { manager.close() }

    const incompletePath = join(dir, 'incomplete.sqlite')
    createSyntheticDictionary(incompletePath, { omitTable: 'proper_names' })
    const incomplete = new OpenLearnerDictionary(incompletePath)
    try {
      expect(() => incomplete.validateSchema()).toThrow('数据库缺少必要的数据表：proper_names')
    } finally { incomplete.close() }
  })

  it('reports corrupted installed text dictionaries as lookup errors', async () => {
    const dir = temporaryDir()
    const badText = join(dir, 'bad.sqlite')
    writeFileSync(badText, 'not a sqlite database')
    const assetsDir = join(dir, 'assets')
    mkdirSync(assetsDir, { recursive: true })
    copyFileSync(badText, join(assetsDir, 'open-learner-dict.sqlite'))
    const manager = new DictionaryManager({ dataDir: dir })
    try {
      const status = manager.status()
      expect(status.text.installed).toBe(false)
      expect(status.text.error).toBeTruthy()
      expect(() => manager.lookup('software')).toThrow('文字词库读取失败')
    } finally { manager.close() }
  })
})

const sqlitePath = process.env.OPEN_LEARNER_DICT_SQLITE
const mddPath = process.env.OPEN_LEARNER_DICT_MDD
const hasSqlite = Boolean(sqlitePath && existsSync(sqlitePath))
const hasMdd = Boolean(mddPath && existsSync(mddPath))

describe.skipIf(!hasSqlite)('OpenLearnerDictionary with the real Open Learner Dict SQLite release', () => {
  it('finds required words, inflections, phrases and gives suggestions for missing words', () => {
    const dictionary = new OpenLearnerDictionary(sqlitePath!)
    try {
      const meta = dictionary.meta()
      expect(meta.version).toMatch(/^\d+\.\d+/)
      expect(meta.license).toBe('CC BY-SA 4.0')

      const words = ['software', 'running', 'went', 'children', 'better', 'SOFTWARE!', '  Take-Off  ']
      for (const word of words) {
        const result = dictionary.lookup(word)
        expect(result.found, word).toBe(true)
        expect(result.entries.length, word).toBeGreaterThan(0)
        expect(result.entries.length, word).toBeLessThanOrEqual(4)
      }
      expect(dictionary.lookup('software').entries.some(entry => entry.senses.some(sense => Boolean(sense.zh && sense.english)))).toBe(true)
      expect(dictionary.lookup('went').entries.some(entry => entry.word === 'go' || entry.matchType !== 'exact')).toBe(true)
      expect(dictionary.lookup('children').entries.some(entry => entry.word === 'child' || entry.matchType !== 'exact')).toBe(true)

      for (const phrase of ['take off', 'look forward to']) {
        const result = dictionary.lookup(phrase)
        expect(result.found, phrase).toBe(true)
        expect(result.entries.some(entry => entry.layer === 'phrase'), phrase).toBe(true)
      }

      const missing = dictionary.lookup('zzzznotaword')
      expect(missing.found).toBe(false)
      expect(missing.entries).toEqual([])
      expect(missing.message).toBeTruthy()
      expect(dictionary.lookup('softw').suggestions.length).toBeGreaterThan(0)
      expect(dictionary.lookup('softw').suggestions).toContain('software')
      expect(dictionary.lookup('...').found).toBe(false)
    } finally { dictionary.close() }
  })

  it.skipIf(!hasMdd)('resolves real offline pronunciation keys from the official MDD', () => {
    const dictionary = new OpenLearnerDictionary(sqlitePath!)
    const reader = new MddReader(mddPath!)
    try {
      expect(reader.keyCount()).toBeGreaterThan(50000)
      const software = dictionary.lookup('software').entries[0]
      expect(software.audio?.uk).toBeTruthy()
      expect(software.audio?.us).toBeTruthy()
      const uk = reader.get(software.audio!.uk!)
      const us = reader.get(software.audio!.us!)
      expect(uk?.mime).toBe('audio/mpeg')
      expect(us?.mime).toBe('audio/mpeg')
      expect(uk!.data.length).toBeGreaterThan(500)
      expect(us!.data.length).toBeGreaterThan(500)
      for (const clip of [uk!.data, us!.data]) {
        const id3 = clip.subarray(0, 3).toString('latin1') === 'ID3'
        const frameSync = clip[0] === 0xff && (clip[1] & 0xe0) === 0xe0
        expect(id3 || frameSync).toBe(true)
      }
      expect(reader.get('\\uk\\definitely-not-a-word.mp3')).toBeUndefined()
    } finally { reader.close(); dictionary.close() }
  })

  it('reports local lookup latency for the required queries', () => {
    const dictionary = new OpenLearnerDictionary(sqlitePath!)
    try {
      const queries = ['software', 'running', 'went', 'children', 'better', 'take off', 'look forward to', 'zzzznotaword']
      const summary: string[] = []
      for (const query of queries) {
        dictionary.lookup(query)
        const samples: number[] = []
        for (let i = 0; i < 60; i++) {
          const start = performance.now()
          const result = dictionary.lookup(query)
          samples.push(performance.now() - start)
          expect(result.found, query).toBe(query !== 'zzzznotaword')
        }
        samples.sort((a, b) => a - b)
        const average = samples.reduce((sum, value) => sum + value, 0) / samples.length
        expect(average, query).toBeLessThan(50)
        const top = dictionary.lookup(query).entries[0]
        summary.push(`${query} -> ${top ? `${top.word} (${top.layer}, ${top.matchType})` : '未找到'} | avg ${average.toFixed(2)} ms, p95 ${samples[Math.floor(samples.length * 0.95)].toFixed(2)} ms`)
      }
      console.info(`[dictionary benchmark]\n${summary.join('\n')}`)
    } finally { dictionary.close() }
  })
})

describe.skipIf(!hasSqlite)('DictionaryManager import, update and restart with real assets', () => {
  it('imports SQLite, keeps user data across update/restart/removal and works without audio', async () => {
    const dir = temporaryDir()
    const favoritesPath = join(dir, 'learning-notebook.json')
    const favorites = JSON.stringify({ words: [{ term: 'take off', sentence: 'The plane will take off soon.', sourceId: 'video-1', timestamp: 42 }] })
    writeFileSync(favoritesPath, favorites, 'utf8')
    const manager = new DictionaryManager({ dataDir: dir })
    try {
      const imported = await manager.importAsset('text', sqlitePath!)
      expect(imported.imported).toBe('text')
      expect(imported.status.text.installed).toBe(true)
      expect(imported.status.text.version).toMatch(/^\d+\.\d+/)
      expect(imported.status.text.entryCount).toBeGreaterThan(10000)
      expect(imported.status.audio.installed).toBe(false)
      expect(imported.status.examples.installed).toBe(false)

      const lookup = manager.lookup('take off')
      expect(lookup.found).toBe(true)
      expect(manager.audio({ audioKey: '\\uk\\software.mp3' }).message).toContain('未安装')

      const updated = await manager.importAsset('text', sqlitePath!)
      expect(updated.status.text.installed).toBe(true)
      expect(manager.lookup('went').found).toBe(true)
      expect(readFileSync(favoritesPath, 'utf8')).toBe(favorites)
    } finally { manager.close() }

    const restarted = new DictionaryManager({ dataDir: dir })
    try {
      expect(restarted.hasTextDictionary()).toBe(true)
      expect(restarted.lookup('software').found).toBe(true)
      const removed = restarted.removeAsset('text')
      expect(removed.text.installed).toBe(false)
      expect(restarted.lookup('software').message).toContain('尚未安装')
      expect(readFileSync(favoritesPath, 'utf8')).toBe(favorites)
    } finally { restarted.close() }
  })
})
