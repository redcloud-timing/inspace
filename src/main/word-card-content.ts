import type { CardEvent, LearningCard } from '../shared/learning-notebook'
import type { DictionaryResult } from '../shared/types'

export function sourceSentence(text: string, word: string): string | undefined {
  const escaped = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!escaped) return undefined
  const pattern = new RegExp(`(?:^|[^a-z])${escaped}(?=$|[^a-z])`, 'i')
  const sentence = (text.match(/[^.!?\n]+[.!?]*/g) ?? [text]).find(sentence => pattern.test(sentence))?.trim()
  return sentence && sentence.length <= 10000 ? sentence : undefined
}

/** Only fills missing fields. An AI example is never promoted to the original sentence. */
export function wordCardPatch(card: LearningCard, events: CardEvent[], dictionary: DictionaryResult | undefined, resolveSource: (event: CardEvent) => string | undefined): Partial<LearningCard> {
  if (card.kind !== 'word') return {}
  const details = { ...card.wordDetails }, previous = JSON.stringify(details)
  if (!details.phonetic && dictionary?.phonetic) details.phonetic = dictionary.phonetic.slice(0, 200)
  const explanation = card.explanation || dictionary?.definitions[0]?.slice(0, 2000) || ''
  const partOfSpeech = explanation.match(/^(n|v|vt|vi|adj|a|adv|ad|prep|pron|conj|interj)\./i)?.[0]
  if (!details.partOfSpeech && partOfSpeech) details.partOfSpeech = partOfSpeech
  if (!details.englishDefinition && dictionary?.englishDefinitions?.length) {
    const matches = partOfSpeech ? dictionary.englishDefinitions.filter(line => line.toLowerCase().startsWith(partOfSpeech.toLowerCase())) : []
    details.englishDefinition = (matches[0] || dictionary.englishDefinitions[0]).replace(/^(?:n|v|vt|vi|s|a|adj|adv|r)\.\s*/i, '').slice(0, 2000)
    details.definitionSource = dictionary.definitionSource || 'ECDICT'
  }
  if (!details.originalSentence) {
    for (const event of events) {
      if (event.type !== 'created' && event.type !== 'marked') continue
      if (!event.source && !event.materialSource) continue
      const text = event.materialSource?.quote || event.quote || resolveSource(event)
      const original = text && sourceSentence(text, card.title)
      if (original && original.length <= 10000) { details.originalSentence = original; break }
    }
  }
  return { ...(explanation !== card.explanation ? { explanation } : {}), ...(JSON.stringify(details) !== previous ? { wordDetails: details } : {}) }
}
