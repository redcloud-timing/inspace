import { buildCoachingPrompt, type PracticePreferences } from './practice-options'
import { cardPracticePrompt, type CardPracticeRequest, type LearningCard } from './learning-notebook'
import { practicePromptMaxLength } from './prompt-templates'

/** Shared by actual startup and Settings preview, including the combined card boundary. */
export function buildPracticeStartPrompt(preferences: PracticePreferences, cardContext?: { cards: LearningCard[]; request: CardPracticeRequest; interests: string }): string {
  const prompt = buildCoachingPrompt(preferences) + (cardContext ? '\n\n' + cardPracticePrompt(cardContext.cards, cardContext.request, cardContext.interests, preferences.promptOverrides) : '')
  if (prompt.length > practicePromptMaxLength) throw new Error('组合后的练习提示词超过 80,000 字符，没有截断发送。请缩短自定义模板、材料或卡片内容。')
  return prompt
}
