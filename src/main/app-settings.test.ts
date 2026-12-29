import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppSettingsStore, defaultPracticePreferences, defaultSubtitlePreferences, parseSubtitleUpdate } from './app-settings'
import { legacyEnglishBasePrompt } from '../shared/practice-options'

describe('AppSettingsStore', () => {
  it('migrates the original English prompt while preserving user overrides and preferences across restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speaksub-settings-')); const path = join(directory, 'app.json')
    try {
      const promptOverrides = { 'scene.daily': '日常自定义', 'scene.debate': '辩论自定义', 'length.short': '两句话以内', 'review.general': '复盘自定义', 'video.listen': '精听自定义', 'video.context': '新句自定义', 'cards.hints': '卡片提示自定义', 'review.cardsEvidence': '引用自定义' }
      writeFileSync(path, JSON.stringify({ providers: { 'chatgpt-web': true }, practicePreferences: { ...defaultPracticePreferences, mode: 'text', basePrompt: legacyEnglishBasePrompt, promptOverrides } }))
      const store = new AppSettingsStore(path)
      const migrated = store.practicePreferences()
      expect(migrated).toMatchObject({ mode: 'text', basePrompt: defaultPracticePreferences.basePrompt, promptOverrides })
      store.setPracticePreferences(migrated)
      expect(new AppSettingsStore(path).practicePreferences()).toEqual(migrated)
      expect(new AppSettingsStore(path).providerReady('chatgpt-web')).toBe(true)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('recovers from corrupt data and persists ChatGPT readiness', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speaksub-settings-')); const path = join(directory, 'app.json')
    try {
      writeFileSync(path, '{broken', 'utf8'); const store = new AppSettingsStore(path)
      expect(store.providerReady('chatgpt-web')).toBe(false)
      store.setProviderReady('chatgpt-web', true)
      expect(store.connection('chatgpt-web', true)).toMatchObject({ ready: true, providers: { 'chatgpt-web': true } })
      expect(store.archiveDirectory('D:/default')).toBe('D:/default')
      store.setArchiveDirectory('D:/SpeakSub archive')
      expect(store.archiveDirectory('D:/default')).toBe('D:/SpeakSub archive')
      expect(store.microphoneShortcut()).toBe('F8')
      store.setMicrophoneShortcut('Ctrl+Shift+M')
      expect(store.microphoneShortcut()).toBe('Ctrl+Shift+M')
      expect(store.microphoneInput()).toEqual({ deviceId: 'default', label: '系统默认', labelIndex: 0 })
      const selected = { deviceId: 'local-device-id', label: 'External microphone', labelIndex: 0 }
      store.setMicrophoneInput(selected)
      expect(new AppSettingsStore(path).microphoneInput()).toEqual(selected)
      expect(() => store.setMicrophoneInput({ ...selected, labelIndex: -1 })).toThrow()
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('rejects subtitle values outside the UI boundary', () => {
    expect(() => parseSubtitleUpdate(defaultSubtitlePreferences, { fontSize: 200 })).toThrow()
  })
  it('migrates fixed-line subtitles to scrollable history and persists the optional compact view', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speaksub-history-')); const path = join(directory, 'app.json')
    try {
      const { historyMode: _oldMode, ...oldSettings } = defaultSubtitlePreferences
      writeFileSync(path, JSON.stringify({ providers: { 'chatgpt-web': true }, subtitle: oldSettings }))
      const store = new AppSettingsStore(path)
      expect(store.readSubtitle()).toMatchObject({ historyMode: 'all', maxLines: 4 })
      store.saveSubtitle(parseSubtitleUpdate(store.readSubtitle(), { historyMode: 'compact', maxLines: 6 }))
      expect(new AppSettingsStore(path).readSubtitle()).toMatchObject({ historyMode: 'compact', maxLines: 6 })
      expect(new AppSettingsStore(path).providerReady('chatgpt-web')).toBe(true)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('migrates saved split subtitles to the fixed same-side layout', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speaksub-settings-')); const path = join(directory, 'app.json')
    try {
      writeFileSync(path, JSON.stringify({ providers: { 'chatgpt-web': false }, subtitle: { ...defaultSubtitlePreferences, layout: 'split' } }), 'utf8')
      expect(new AppSettingsStore(path).readSubtitle()).toEqual(defaultSubtitlePreferences)
      expect(parseSubtitleUpdate(defaultSubtitlePreferences, { layout: 'split' })).toEqual(defaultSubtitlePreferences)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('persists coaching preferences without losing existing login or subtitle settings', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speaksub-settings-')); const path = join(directory, 'app.json')
    try {
      writeFileSync(path, JSON.stringify({ providers: { 'chatgpt-web': true }, subtitle: defaultSubtitlePreferences, practicePreferences: { source: 'api-direct', mode: 'text', scenarioTemplateId: 'travel' } }))
      const store = new AppSettingsStore(path)
      expect(store.practicePreferences()).toMatchObject({ mode: 'text', activity: 'daily', basePrompt: defaultPracticePreferences.basePrompt })
      expect(store.providerReady('chatgpt-web')).toBe(true)
      const preferences = { ...defaultPracticePreferences, basePrompt: 'Be a patient teacher.\nAsk about my examples.', activity: 'custom' as const, content: 'Discuss my article', coaching: { ...defaultPracticePreferences.coaching, correctionTiming: 'after-turn' as const } }
      store.setPracticePreferences(preferences)
      const reopened = new AppSettingsStore(path)
      expect(reopened.practicePreferences()).toEqual(preferences)
      expect(reopened.readSubtitle()).toEqual(defaultSubtitlePreferences)
      expect(() => store.setPracticePreferences({ ...preferences, mode: 'video' } as never)).toThrow()
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
