import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SubtitleWallpaperStore } from './subtitle-wallpaper'
import { AppSettingsStore, defaultSubtitlePreferences, parseSubtitleUpdate } from './app-settings'
import { fitSubtitleBounds } from './window-layout'

describe('subtitle wallpaper and compact bounds', () => {
  it('owns a normalized copy, survives original deletion, and serves only valid asset identities', () => {
    const dir = mkdtempSync(join(tmpdir(), 'speakhub-wallpaper-'))
    try {
      const input = join(dir, 'input.webp'); writeFileSync(input, 'source')
      const store = new SubtitleWallpaperStore(join(dir, 'wallpapers'))
      const id = store.import(input, () => Buffer.from('normalized png'))
      expect(store.import(input, () => Buffer.from('normalized png'))).toBe(id)
      unlinkSync(input)
      expect(readFileSync(store.resolve(`speakhub-wallpaper://local/${id}`)!, 'utf8')).toBe('normalized png')
      for (const url of [`speakhub-wallpaper://evil/${id}`, 'speakhub-wallpaper://local/../../app-settings.json', `speakhub-wallpaper://local/${id}?x=1`, 'file:///c:/private.png']) expect(store.resolve(url)).toBeUndefined()
      const settings = new AppSettingsStore(join(dir, 'settings.json'))
      settings.saveSubtitle({ ...defaultSubtitlePreferences, fontSize: 12, bounds: { x: 50, y: 80, width: 350, height: 110 }, wallpaper: { id, position: 75, shade: .4, blur: 4, opacity: .8 }, lineOpacity: .65 })
      const saved = new AppSettingsStore(join(dir, 'settings.json')).readSubtitle()
      expect(saved.wallpaper?.id).toBe(id); expect(saved.bounds?.height).toBe(110)
      expect(parseSubtitleUpdate(saved, { wallpaper: undefined }).wallpaper).toBeUndefined()
      expect(() => parseSubtitleUpdate(saved, { wallpaper: { ...saved.wallpaper, id: '../private' } })).toThrow()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('keeps saved positions on-screen and permits a short subtitle strip', () => {
    expect(fitSubtitleBounds({ x: 100, y: 120, width: 500, height: 110 }, { x: 0, y: 0, width: 1440, height: 900 })).toEqual({ x: 100, y: 120, width: 500, height: 110 })
    expect(fitSubtitleBounds({ x: -2000, y: 1400, width: 500, height: 110 }, { x: 0, y: 0, width: 1440, height: 900 })).toEqual({ x: 0, y: 790, width: 500, height: 110 })
  })
})
