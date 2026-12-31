export type DictionaryEntryLayer = 'core' | 'gloss' | 'phrase' | 'collocation' | 'proper'
export type DictionaryMatchType = 'exact' | 'alias' | 'inflection' | 'form'
export type DictionaryAccent = 'uk' | 'us'
export type DictionaryAssetKind = 'text' | 'audio' | 'examples'

export interface DictionaryExample {
  en: string
  zh?: string
  zhHant?: string
  audioKey?: string
}

export interface DictionarySenseRelation {
  type: 'synonym' | 'antonym' | string
  word: string
}

export interface DictionarySense {
  id: string
  index: number
  pos?: string
  zh?: string
  zhHant?: string
  english?: string
  register: string[]
  grammarTag?: string
  ipaUs?: string
  ipaUk?: string
  examples: DictionaryExample[]
  patterns: string[]
  relations: DictionarySenseRelation[]
}

export interface DictionarySynonymItem {
  word: string
  entryId: string
  nuanceZh: string
  register: string
  collocation: string
  exampleEn: string
  exampleZh: string
}

export interface DictionarySynonymGroup {
  id: string
  pos: string
  coreDiffZh: string
  items: DictionarySynonymItem[]
}

export interface DictionaryCollocation {
  id: string
  text: string
  pattern?: string
  zh?: string
  zhHant?: string
  confidence?: string
}

export interface DictionaryUsageNote {
  kind: 'usage_tip' | 'synonym_note' | string
  zh: string
  zhHant?: string
}

export interface DictionaryProperName {
  index: number
  type?: string
  zh?: string
  zhHant?: string
  note?: string
  noteHant?: string
}

export interface DictionaryEntryAudio {
  uk?: string
  us?: string
  /** Alternative pronunciation files shipped for heteronyms (`word__1.mp3` ...). */
  ukVariants?: string[]
  usVariants?: string[]
}

export interface DictionaryEntry {
  id: string
  word: string
  layer: DictionaryEntryLayer
  matchType: DictionaryMatchType
  matchedForm?: string
  inflectionTypes: string[]
  lemma?: string
  phonetic?: string
  ipaUs?: string
  ipaUk?: string
  syllables?: string
  level?: string
  rank?: number
  zipf?: number
  examTags: string[]
  listTags: string[]
  wordFamily: string[]
  spellingVariants: string[]
  affixes: string[]
  inflections: Record<string, string>
  confidence?: string
  senses: DictionarySense[]
  properNames: DictionaryProperName[]
  synonyms: DictionarySynonymGroup[]
  collocations: DictionaryCollocation[]
  usageNotes: DictionaryUsageNote[]
  relatedCollocations: DictionaryCollocation[]
  audio?: DictionaryEntryAudio
}

export interface DictionaryLookupResponse {
  found: boolean
  query: string
  normalizedQuery: string
  entries: DictionaryEntry[]
  suggestions: string[]
  /** True when the lookup could not run because no text dictionary is installed yet. */
  missingTextDictionary?: boolean
  message?: string
  version?: string
  license?: string
  attribution?: string
}

export interface DictionaryAudioRequest {
  audioKey: string
}

export interface DictionaryAudioResponse {
  found: boolean
  dataBase64?: string
  mime?: string
  message?: string
}

export interface DictionaryAssetStatus {
  installed: boolean
  path?: string
  version?: string
  sizeBytes?: number
  updatedAt?: string
  entryCount?: number
  audioCount?: number
  license?: string
  attribution?: string
  source?: string
  error?: string
}

export interface DictionaryStatus {
  text: DictionaryAssetStatus
  audio: DictionaryAssetStatus
  examples: DictionaryAssetStatus
  license: string
  attribution: string
  sourceUrl: string
  dataDir: string
  bundled: boolean
}

export interface DictionaryImportResult {
  status: DictionaryStatus
  imported: DictionaryAssetKind
  message: string
}

export interface DictionaryApi {
  lookup(query: string, sentence?: string): Promise<DictionaryLookupResponse>
  audio(request: DictionaryAudioRequest): Promise<DictionaryAudioResponse>
  status(): Promise<DictionaryStatus>
  importAsset(kind: DictionaryAssetKind): Promise<DictionaryImportResult | undefined>
  removeAsset(kind: DictionaryAssetKind): Promise<DictionaryStatus>
  openDataDir(): Promise<void>
  /** Open the upstream release page so the user can download the dictionary manually. */
  openDownloadPage(): Promise<void>
}

export const DICTIONARY_ATTRIBUTION = 'Open Learner Dict（open-learner-dict）'
export const DICTIONARY_SOURCE_URL = 'https://github.com/greypapl/open-learner-dict'
export const DICTIONARY_RELEASES_URL = 'https://github.com/greypapl/open-learner-dict/releases/latest'
export const DICTIONARY_LICENSE = 'CC BY-SA 4.0'
export const DICTIONARY_MISSING_MESSAGE = '尚未安装文字词库。请先下载 Open Learner Dict 文字词库，再在设置 → 本地词典中手动导入（SQLite 文件或 ZIP）。'
