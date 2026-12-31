import { BrowserWindow, screen } from 'electron'
import { parseSubtitleUpdate } from './app-settings'
import type { SubtitlePreferences } from '../shared/types'
import { fitSubtitleBounds, resizeBounds, subtitleBounds, subtitleHeight, subtitleMinimumHeight, type ResizeDirection } from './window-layout'

export interface SubtitleOverlayOptions {
  initial: SubtitlePreferences
  preloadPath: string
  rendererUrl: string
  persist: (settings: SubtitlePreferences) => void
  broadcast: (channel: string, settings: SubtitlePreferences) => void
}

/** Owns the overlay window, its persisted bounds and visibility transitions. */
export class SubtitleOverlay {
  private window: BrowserWindow | undefined
  private boundsTimer: ReturnType<typeof setTimeout> | undefined
  settings: SubtitlePreferences

  constructor(private readonly options: SubtitleOverlayOptions) {
    this.settings = options.initial
  }

  get webContents(): Electron.WebContents | undefined { return this.window?.webContents }
  get rootWindow(): BrowserWindow | undefined { return this.window }

  create(): void {
    const bounds = subtitleBounds(screen.getPrimaryDisplay().workArea, undefined, subtitleHeight(this.settings.fontSize, this.settings.maxLines))
    this.window = new BrowserWindow({ ...bounds, transparent: true, frame: false, alwaysOnTop: true, resizable: false, minWidth: 320, minHeight: 100, skipTaskbar: true, hasShadow: false, webPreferences: { preload: this.options.preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
    this.window.setAlwaysOnTop(true, 'pop-up-menu')
    void this.window.loadURL(this.options.rendererUrl)
    this.window.hide()
    this.window.webContents.once('did-finish-load', () => this.setInteractive(false))
    this.window.on('moved', () => this.scheduleBoundsPersistence())
    this.window.on('resized', () => this.scheduleBoundsPersistence())
    this.window.on('close', () => this.persistBounds())
  }

  close(): void { this.window?.close() }

  setInteractive(interactive: boolean): void { this.window?.setIgnoreMouseEvents(!interactive, { forward: true }) }

  show(): SubtitlePreferences {
    if (this.window) {
      const current = this.settings.bounds ?? this.window.getBounds()
      const bounds = fitSubtitleBounds(current, screen.getDisplayMatching(current).workArea)
      this.window.setBounds(bounds)
      this.settings = { ...this.settings, bounds }
      this.setInteractive(false)
      this.window.show()
      this.window.moveTop()
    }
    this.settings = { ...this.settings, visible: true }
    this.persist()
    return this.settings
  }

  hide(): SubtitlePreferences {
    this.settings = { ...this.settings, visible: false }
    this.window?.hide()
    this.persist()
    return this.settings
  }

  update(input: Partial<SubtitlePreferences>): SubtitlePreferences {
    const wasLocked = this.settings.locked
    const wasVisible = this.settings.visible
    this.settings = parseSubtitleUpdate(this.settings, input)
    if (this.window && this.settings.bounds && this.settings.bounds.height < subtitleMinimumHeight(this.settings.fontSize)) {
      this.settings = { ...this.settings, bounds: fitSubtitleBounds({ ...this.settings.bounds, height: subtitleMinimumHeight(this.settings.fontSize) }, screen.getDisplayMatching(this.settings.bounds).workArea) }
      this.window.setBounds(this.settings.bounds!)
    }
    if (wasLocked !== this.settings.locked) this.setInteractive(false)
    if (!wasVisible && this.settings.visible) return this.show()
    if (wasVisible && !this.settings.visible) return this.hide()
    this.persist()
    return this.settings
  }

  replace(settings: SubtitlePreferences): SubtitlePreferences {
    this.settings = settings
    this.persist()
    return this.settings
  }

  move(origin: { x: number; y: number; width: number; height: number }, dx: number, dy: number): SubtitlePreferences {
    if (!this.window || this.settings.locked) return this.settings
    this.window.setBounds({ ...origin, x: origin.x + dx, y: origin.y + dy })
    this.settings = { ...this.settings, bounds: this.window.getBounds() }
    this.options.broadcast('subtitle:settings', this.settings)
    this.scheduleBoundsPersistence()
    return this.settings
  }

  resize(direction: ResizeDirection, origin: { x: number; y: number; width: number; height: number }, dx: number, dy: number): SubtitlePreferences {
    if (!this.window || this.settings.locked) return this.settings
    const bounds = fitSubtitleBounds(resizeBounds(origin, direction, dx, dy, 320, subtitleMinimumHeight(this.settings.fontSize)), screen.getDisplayMatching(origin).workArea)
    this.window.setBounds(bounds)
    this.settings = { ...this.settings, bounds: this.window.getBounds() }
    this.options.broadcast('subtitle:settings', this.settings)
    this.scheduleBoundsPersistence()
    return this.settings
  }

  private persist(): void {
    this.options.persist(this.settings)
    this.options.broadcast('subtitle:settings', this.settings)
  }

  private scheduleBoundsPersistence(): void {
    if (this.boundsTimer) clearTimeout(this.boundsTimer)
    this.boundsTimer = setTimeout(() => { this.boundsTimer = undefined; this.persistBounds() }, 120)
  }

  private persistBounds(): void {
    if (this.boundsTimer) { clearTimeout(this.boundsTimer); this.boundsTimer = undefined }
    if (!this.window || this.window.isDestroyed() || this.settings.locked || !this.settings.visible) return
    this.settings = { ...this.settings, bounds: this.window.getBounds() }
    this.persist()
  }
}
