import { z } from 'zod'
import { practicePromptMaxLength } from '../shared/prompt-templates'
import type { PracticeProfile } from '../shared/types'
import { companionSourceSchema } from '../shared/trainer-companion'
import { buildLegacyPracticePrompt } from '../shared/legacy-practice-prompt'

const practiceProfileSchema = z.object({
  trainerContext: companionSourceSchema.optional(),
  topic: z.string().trim().min(1).max(80),
  level: z.enum(['A1', 'A2', 'B1', 'B2', 'C1']).optional(),
  correctionStrength: z.enum(['light', 'normal', 'strict']),
  source: z.literal('chatgpt-web'),
  mode: z.enum(['text', 'voice']),
  focus: z.string().trim().max(2_000).optional(),
  prompt: z.string().trim().min(1).max(practicePromptMaxLength).optional(),
  systemPrompt: z.string().trim().min(1).max(8_000).optional()
})

export function parsePracticeProfile(input: unknown): PracticeProfile {
  return practiceProfileSchema.parse(input)
}

export function buildPracticePrompt(profile: Pick<PracticeProfile, 'topic' | 'level' | 'correctionStrength' | 'focus' | 'prompt'>): string {
  if ('prompt' in profile && profile.prompt) return `${profile.prompt}${profile.focus ? `\n\n本次重点：\n${profile.focus}` : ''}`
  return buildLegacyPracticePrompt(profile)
}
