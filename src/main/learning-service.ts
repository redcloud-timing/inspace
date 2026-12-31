import { z } from 'zod'
import type { DictionaryResult, ReviewResult, SessionFavoriteSentence, SessionSentenceAnalysis } from '../shared/types'
import { LocalDictionary } from './local-dictionary'
import type { PromptOverrides } from '../shared/prompt-templates'
import { buildReviewPrompt } from '../shared/review-prompt'
import { cardUpdateSchema, learningTurns, type CardAIUpdate, type LearningCard } from '../shared/learning-notebook'
import { DICTIONARY_MISSING_MESSAGE, type DictionaryLookupResponse } from '../shared/dictionary'
import type { DictionaryManager } from './dictionary-manager'
const reviewSchema = z.object({
  topic: z.string(), summary: z.string(),
  issues: z.array(z.object({ original: z.string(), improved: z.string(), reason: z.string() })),
  vocabulary: z.array(z.object({ term: z.string(), meaning: z.string(), example: z.string().optional() })),
  nextPractice: z.string(),
  assessment: z.object({
    estimatedCefr: z.enum(['A1', 'A2', 'B1', 'B2', 'C1']),
    scores: z.object({ accuracy: z.number().min(0).max(100), vocabulary: z.number().min(0).max(100), fluency: z.number().min(0).max(100), interaction: z.number().min(0).max(100) }),
    errorCategories: z.array(z.object({ category: z.enum(['grammar', 'word-choice', 'tense', 'articles', 'prepositions', 'fluency', 'coherence', 'interaction', 'other']), count: z.number().int().min(1).max(100) })).max(9),
    weakPoints: z.array(z.string()).max(6)
  }).optional()
})

const sentenceAnalysisSchema = z.object({
  translation: z.string().min(1).max(500),
  structure: z.string().min(1).max(300),
  reusablePattern: z.string().min(1).max(300),
  expressions: z.array(z.object({ phrase: z.string().min(1).max(100), meaning: z.string().min(1).max(200) })).max(4),
  breakdown: z.array(z.object({ part: z.string().min(1).max(200), explanation: z.string().min(1).max(300) })).max(5),
  examples: z.array(z.string().min(1).max(300)).max(3),
  tip: z.string().max(300).optional()
})

const reviewWithSentencesSchema = reviewSchema.extend({
  cardUpdates: z.array(cardUpdateSchema).max(6).optional(),
  sentenceAnalyses: z.array(z.object({ sourceMessageId: z.string().min(1).max(2_000), analysis: sentenceAnalysisSchema })).max(100)
})


function archiveForReview(archiveMarkdown: string): string {
  const payload = archiveMarkdown.match(/<!-- speaksub-session:([A-Za-z0-9+/=]+) -->/)?.[1]
  if (payload) {
    try {
      const metadata = z.object({ source: z.enum(['chatgpt-web', 'api-direct']).optional(), events: z.array(z.object({ speaker: z.enum(['assistant', 'user']), text: z.string(), receivedAt: z.string().optional(), isSetup: z.boolean().optional() })) }).parse(JSON.parse(Buffer.from(payload, 'base64').toString('utf8')))
      if (metadata.events.some(turn => turn.isSetup !== undefined)) return learningTurns({ source: metadata.source, transcript: metadata.events }).map(turn => `### ${turn.speaker === 'user' ? 'Me' : 'AI'} at ${turn.receivedAt ?? 'unknown'}\n\n${turn.text}`).join('\n\n')
    } catch { /* Older text-only archives use the legacy parser below. */ }
  }
  const withoutEmbeddedMetadata = archiveMarkdown.replace(/\n?<!-- speaksub-session:[A-Za-z0-9+/=]+ -->\n?/g, '\n')
  const withoutExistingReview = withoutEmbeddedMetadata.replace(/\n\n## Review\n\n[\s\S]*$/, '')
  if (!/^source:\s*chatgpt-web\s*$/m.test(withoutExistingReview)) return withoutExistingReview
  const transcriptStart = withoutExistingReview.indexOf('## Transcript')
  if (transcriptStart < 0) return withoutExistingReview
  const transcript = withoutExistingReview.slice(transcriptStart)
  const firstSetupTurn = /### Me at [^\n]+\n\n[\s\S]*?(?=\n\n### (?:AI|Me)(?: · 已打断)? at |\n\n## |$)/
  if (!firstSetupTurn.test(transcript)) return withoutExistingReview
  return `${withoutExistingReview.slice(0, transcriptStart)}${transcript.replace(firstSetupTurn, '_Initial practice setup prompt omitted from learner review._')}`
}


export class LearningService {
  private readonly dictionary: LocalDictionary
  constructor(dictionaryDir: string, private readonly ask: (prompt: string) => Promise<unknown>, private readonly getPromptOverrides: () => PromptOverrides = () => ({}), private readonly dictionaryManager?: DictionaryManager) { this.dictionary = new LocalDictionary(dictionaryDir) }
  private richToLegacy(rich: DictionaryLookupResponse): DictionaryResult | undefined {
    if (!rich.found || !rich.entries.length) return undefined
    const definitions: string[] = [], englishDefinitions: string[] = []
    for (const entry of rich.entries) {
      for (const sense of entry.senses) {
        const zh = sense.zh || sense.english
        if (zh && !definitions.includes(zh)) definitions.push(zh)
        if (sense.english && !englishDefinitions.includes(sense.english)) englishDefinitions.push(sense.english)
      }
      for (const name of entry.properNames) {
        const zh = name.zh || name.note
        if (zh && !definitions.includes(zh)) definitions.push(zh)
      }
    }
    const first = rich.entries[0]
    return {
      query: rich.query,
      phonetic: first.ipaUk || first.ipaUs || first.senses.find(sense => sense.ipaUk || sense.ipaUs)?.ipaUk || first.senses.find(sense => sense.ipaUs)?.ipaUs,
      definitions: definitions.length ? definitions : ['本地词典暂无释义。'],
      englishDefinitions: englishDefinitions.length ? englishDefinitions : undefined,
      definitionSource: `${rich.attribution ?? 'Open Learner Dict'} · ${rich.license ?? 'CC BY-SA 4.0'}`
    }
  }
  lookupLocal(query: string): DictionaryResult | undefined {
    if (this.dictionaryManager?.hasTextDictionary()) {
      const rich = this.dictionaryManager.lookup(query)
      return rich.found ? this.richToLegacy(rich) : undefined
    }
    return this.dictionary.lookup(query)
  }
  /** Rich dictionary lookup used by the in-page word/phrase popovers. */
  lookupDictionary(query: string, _sentence?: string): DictionaryLookupResponse {
    if (this.dictionaryManager) return this.dictionaryManager.lookup(query)
    return {
      found: false, query, normalizedQuery: query.toLowerCase(), entries: [], suggestions: [],
      missingTextDictionary: true,
      message: DICTIONARY_MISSING_MESSAGE
    }
  }
  async lookup(query: string, _sentence?: string): Promise<DictionaryResult> {
    if (this.dictionaryManager?.hasTextDictionary()) {
      const rich = this.dictionaryManager.lookup(query)
      const found = rich.found ? this.richToLegacy(rich) : undefined
      if (!found) {
        const hints = rich.suggestions.length ? ` 可以试试：${rich.suggestions.slice(0, 5).join('、')}。` : ''
        throw new Error(`本地词典未找到这个词。${hints}`)
      }
      return found
    }
    const legacy = this.dictionary.lookup(query)
    if (!legacy) throw new Error('本地词典未找到这个词，可以在当前对话中请 ChatGPT 解释。')
    return legacy
  }
  async reviewWithSentences(archive: string, strength: string, favorites: string[] = [], sentences: Array<Pick<SessionFavoriteSentence, 'sourceMessageId' | 'text'>> = [], cardContext?: { cards: LearningCard[]; turns: Array<{ speaker: string; text: string }> }): Promise<{ review: ReviewResult; sentenceAnalyses: SessionSentenceAnalysis[]; cardUpdates?: CardAIUpdate[] }> {
    const transcript = archiveForReview(archive)
    if (!transcript.trim()) throw new Error('没有采集到实际对话，本次记录已保存。请先打开 ChatGPT 网页检查连接，再重新开启练习。')
    if (transcript.length > 60_000) throw new Error('这次对话较长，已完整保存。请在 ChatGPT 网页中分段复盘；当前简化版不自动截断对话。')
    const prompt = buildReviewPrompt({ transcript, strength, favorites, sentences, cardContext }, this.getPromptOverrides())
    const parsed = reviewWithSentencesSchema.parse(await this.ask(prompt))
    const expected = new Set(sentences.map(s => s.sourceMessageId))
    const actual = new Set(parsed.sentenceAnalyses.map(s => s.sourceMessageId))
    if (actual.size !== expected.size || parsed.sentenceAnalyses.length !== expected.size || [...actual].some(id => !expected.has(id))) throw new Error('句子分析不完整，可重新生成复盘。')
    const { sentenceAnalyses, cardUpdates, ...review } = parsed
    if (cardContext?.cards.length) {
      const ids = new Set(cardContext.cards.map(card => card.id))
      if (!cardUpdates || cardUpdates.length !== ids.size || new Set(cardUpdates.map(update => update.cardId)).size !== ids.size || cardUpdates.some(update => !ids.has(update.cardId))) throw new Error('卡片复盘不完整，对话已保存，可重新生成复盘。')
    }
    const savedWords = new Set(favorites.map(word => word.toLowerCase()))
    review.vocabulary = review.vocabulary.filter(word => savedWords.has(word.term.toLowerCase()))
    return cardContext?.cards.length ? { review, sentenceAnalyses, cardUpdates } : { review, sentenceAnalyses }
  }
}
