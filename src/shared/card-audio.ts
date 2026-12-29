import type { LearningCard } from './learning-notebook'

export const cardAudioAccent = 'en-GB'
export const cardAudioVoice = 'en-GB-SoniaNeural'

/** Keep background preparation identical to the text exposed by ReviewCard. */
export function cardAudioTexts(card: LearningCard): string[] {
  const sentence = card.wordDetails?.originalSentence || card.example
  return [...new Set([...(card.kind === 'word' ? [card.title] : []), sentence].map(text => text.trim()).filter(Boolean))]
}
