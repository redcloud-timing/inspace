import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { defaultMicrophoneShortcut } from './microphone-shortcut'
import type { ConnectionState, MicrophoneInputSelection, PracticePreferences, SubtitlePreferences, WebPracticeSource } from '../shared/types'
import { defaultPracticePreferences, practicePreferencesSchema } from '../shared/practice-options'
export { defaultPracticePreferences } from '../shared/practice-options'
import { defaultSubtitlePreferences } from '../shared/defaults'

export { defaultSubtitlePreferences } from '../shared/defaults'

const boundsSchema = z.object({ x: z.number().int(), y: z.number().int(), width: z.number().int().min(320).max(10000), height: z.number().int().min(100).max(10000) })
const subtitleSchema = z.object({
  mode: z.enum(['assistant', 'user', 'both']), background: z.enum(['transparent', 'glass', 'solid']),
  backgroundColor: z.string().regex(/^#[0-9a-f]{6}$/i), backgroundOpacity: z.number().min(0.1).max(1), assistantColor: z.string().regex(/^#[0-9a-f]{6}$/i),
  userColor: z.string().regex(/^#[0-9a-f]{6}$/i), fontSize: z.number().int().min(12).max(64), opacity: z.number().min(0.55).max(1), locked: z.boolean(),
  visible: z.boolean(), maxLines: z.number().int().min(2).max(6), bounds: boundsSchema.optional(),
  historyMode: z.enum(['all', 'compact']).default('all'),
  lineOpacity: z.number().min(0.15).max(1).optional(),
  wallpaper: z.object({ id: z.string().regex(/^[a-f0-9]{64}\.png$/), position: z.number().min(0).max(100), shade: z.number().min(0).max(0.85), blur: z.number().min(0).max(24), opacity: z.number().min(0.1).max(1) }).optional()
})
const storedSchema = z.object({
  providers: z.object({ 'chatgpt-web': z.boolean() }),
  subtitle: subtitleSchema.optional(),
  archiveDirectory: z.string().min(1).optional(),
  microphoneShortcut: z.string().min(1).max(80).optional(),
  microphoneInput: z.object({ deviceId: z.string().min(1).max(512), label: z.string().min(1).max(200), labelIndex: z.number().int().min(0).max(32) }).optional(),
  practicePreferences: z.unknown().optional(),
})

export class AppSettingsStore {
  constructor(private readonly path: string) {}
  readSubtitle(): SubtitlePreferences { return this.read().subtitle ?? defaultSubtitlePreferences }
  saveSubtitle(value: SubtitlePreferences): void { this.write({ ...this.read(), subtitle: subtitleSchema.parse(value) }) }
  providerReady(source: WebPracticeSource): boolean { return this.read().providers[source] }
  setProviderReady(source: WebPracticeSource, ready: boolean): void { const value = this.read(); value.providers[source] = ready; this.write(value) }
  connection(source: WebPracticeSource, pageVisible: boolean): ConnectionState { const providers = this.read().providers; return { ready: providers[source], providers, activeProvider: source, pageVisible } }
  archiveDirectory(fallback: string): string { return this.read().archiveDirectory ?? fallback }
  setArchiveDirectory(directory: string): void { this.write({ ...this.read(), archiveDirectory: z.string().min(1).parse(directory) }) }
  activateArchive(directory: string, preferences?: PracticePreferences): void {
    this.write({ ...this.read(), archiveDirectory: z.string().min(1).parse(directory), ...(preferences ? { practicePreferences: practicePreferencesSchema.parse(preferences) } : {}) })
  }
  microphoneShortcut(): string { return this.read().microphoneShortcut ?? defaultMicrophoneShortcut }
  setMicrophoneShortcut(shortcut: string): void { this.write({ ...this.read(), microphoneShortcut: z.string().min(1).max(80).parse(shortcut) }) }
  microphoneInput(): MicrophoneInputSelection { return this.read().microphoneInput ?? { deviceId: 'default', label: '系统默认', labelIndex: 0 } }
  setMicrophoneInput(input: MicrophoneInputSelection): MicrophoneInputSelection {
    const parsed = storedSchema.shape.microphoneInput.unwrap().parse(input)
    this.write({ ...this.read(), microphoneInput: parsed }); return parsed
  }
  practicePreferences(): PracticePreferences { const saved = practicePreferencesSchema.safeParse(this.read().practicePreferences); return saved.success ? saved.data : defaultPracticePreferences }
  setPracticePreferences(preferences: PracticePreferences): PracticePreferences { const parsed = practicePreferencesSchema.parse(preferences); this.write({ ...this.read(), practicePreferences: parsed }); return parsed }
  clear(): void { const archiveDirectory = this.read().archiveDirectory; this.write({ providers: { 'chatgpt-web': false }, subtitle: subtitleSchema.parse(defaultSubtitlePreferences), archiveDirectory }) }

  private read(): z.infer<typeof storedSchema> {
    const fallback = { providers: { 'chatgpt-web': false } }
    if (!existsSync(this.path)) return fallback
    try { return storedSchema.parse(JSON.parse(readFileSync(this.path, 'utf8'))) }
    catch { return fallback }
  }
  private write(value: z.infer<typeof storedSchema>): void { const temporary = `${this.path}.tmp`; writeFileSync(temporary, JSON.stringify(value), 'utf8'); renameSync(temporary, this.path) }
}

export function parseSubtitleUpdate(current: SubtitlePreferences, input: unknown): SubtitlePreferences {
  return subtitleSchema.parse({ ...current, ...(typeof input === 'object' && input ? input : {}) })
}
