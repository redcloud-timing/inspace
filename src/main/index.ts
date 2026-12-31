import { protocol } from 'electron'
import { saveTextAnnotation } from './text-annotation'
import { BookVoice, resolveBookVoiceOpening } from './book-voice'
import { BookStore } from './book-store'
import { TrainerService } from './trainer-service'
import { TrainerStore } from './trainer-store'
import { TrainerCompanion } from './trainer-companion'
import { SubtitleWallpaperStore } from './subtitle-wallpaper'
import type { CompanionSource } from '../shared/trainer-companion'
import { LearningTransfer } from './learning-transfer'
import { MethodologyStore } from './methodology-store'
import { StudySelectorSettings } from './study-selector-settings'
import { StudySelector, requestDeepSeekSelection } from './study-selector'
import { requestChatGPTSelection } from './study-chatgpt'
import { closeChatGPTReviewWindows, requestChatGPTReview } from './chatgpt-review-window'
import { ReviewQueue } from './review-queue'
import { saveSelectorSettingsSchema, selectorStats, studyActionSchema } from '../shared/study-selector'
import { methodAnnotationSchema, methodUrlSchema, saveMethodSchema } from '../shared/methodology'
import { app, BaseWindow, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, nativeImage, net, safeStorage, screen, session, shell, WebContentsView, type OpenDialogOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { ChatGPTAdapter, type SourceAdapter } from './chatgpt-adapter'
import { ChatGPTAutomation } from './chatgpt-automation'
import { placeChatGPTView } from './chatgpt-view-host'
import { clearSavedChatGptBrowserLogin, importChatGptLoginFromBrowser } from './chatgpt-browser-login'
import { ChatGPTMarkerStore } from './chatgpt-marker'
import { BookConversationBinding } from './book-conversation'
import { clearConnectionCaches, chromeCompatibleUserAgent, connectionDiagnosticOrigin, connectionLoginCookieUrl, isAllowedConnectionUrl, isCurrentConnectionPage, loadConnectionUrl, reloadConnectionPage, shouldReportConnectionLoadFailure } from './connection-navigation'
import { LearningService } from './learning-service'
import { DictionaryManager } from './dictionary-manager'
import { DICTIONARY_RELEASES_URL } from '../shared/dictionary'
import { sourceSentence, wordCardPatch } from './word-card-content'
import { InterruptibleTaskHandoff } from './interruptible-task-handoff'
import { SessionCheckpoint } from './session-checkpoint'
import { SpeakSubStore } from './store'
import type { LearningNotebook } from './learning-notebook'
import type { StudyOffer } from '../shared/study-selector'
import { AppSettingsStore, defaultSubtitlePreferences, parseSubtitleUpdate } from './app-settings'
import { defaultMicrophoneShortcut, normalizeMicrophoneShortcut, replaceGlobalMicrophoneShortcut } from './microphone-shortcut'
import { MicrophoneGate, shouldResetMicrophoneGateForNavigation } from './microphone-gate'
import { PracticeController } from './practice-controller'
import { endPracticeWithSubtitles, startPracticeWithSubtitles } from './practice-subtitle-lifecycle'
import { buildPracticePrompt, parsePracticeProfile } from './practice-profile'
import { practicePreferencesSchema } from '../shared/practice-options'
import { buildPracticeStartPrompt } from '../shared/practice-start-prompt'
import { DiagnosticLog } from './diagnostic-log'
import { fitSubtitleBounds, resizeBounds, subtitleBounds, subtitleHeight, subtitleMinimumHeight, type ResizeDirection } from './window-layout'
import { UpdateService } from './update-service'
import { launchInstallerAndQuit } from './installer-launcher'
import { activateExistingWindow } from './window-activation'
import { mergeTranscriptEvent } from '../shared/transcript'
import { cardPracticeSchema, cardRatingSchema, createCardSchema, editCardSchema, learningTurns, type LearningCard } from '../shared/learning-notebook'
import type { AutomationStatus, ConnectionState, CorrectionStrength, MicrophoneGateState, PracticeMode, PracticeProfile, PracticeSession, PracticeSource, SubtitlePreferences, TranscriptEvent } from '../shared/types'

const CHATGPT_URL = 'https://chatgpt.com/'
const CONNECTION_WIDTH = 420
const WEB_PRACTICE_PARTITION = 'persist:speaksub-chatgpt'
const OVERLAY_BOUNDS_PERSIST_DELAY_MS = 120

let mainWindow: BrowserWindow | undefined
let chatHostView: WebContentsView | undefined
let chatBackgroundWindow: BaseWindow | undefined
let overlayWindow: BrowserWindow | undefined
let overlayBoundsPersistenceTimer: ReturnType<typeof setTimeout> | undefined
let adapter: SourceAdapter | undefined
let chatgptAutomation: ChatGPTAutomation | undefined
let store: SpeakSubStore
let appSettings: AppSettingsStore
let learning: LearningService
let dictionaryManager: DictionaryManager | undefined
let methodology: MethodologyStore
let selectorSettings: StudySelectorSettings
let studySelector: StudySelector
let chatMarker: ChatGPTMarkerStore
let activeSession: PracticeSession | undefined
let activeSource: PracticeSource = 'chatgpt-web'
let activeMode: PracticeMode = 'voice'
let events: TranscriptEvent[] = []
let activeSetupPrompt: string | undefined
const setupPrompts = new Set<string>()
let pendingContext: CompanionSource | undefined
let companion: TrainerCompanion
let wallpapers: SubtitleWallpaperStore
const mediaStops = new Map<string, { resolve: () => void; reject: (error: Error) => void }>()
const microphoneRequests = new Map<string, { resolve: () => void; reject: (error: Error) => void }>()
let updateService: UpdateService
const reviewQueue = new ReviewQueue()
let reviewShutdown = false
let subtitle: SubtitlePreferences = defaultSubtitlePreferences
let connection: ConnectionState = { ready: false, pageVisible: true, activeProvider: 'chatgpt-web', providers: { 'chatgpt-web': false } }
let automationStatus: AutomationStatus = { phase: 'idle', message: 'Ready to practice.' }
let studioBounds: Electron.Rectangle
const practiceController = new PracticeController()
const textReplies = new InterruptibleTaskHandoff()
let diagnostics: DiagnosticLog
let sessionCheckpoint: SessionCheckpoint | undefined
let trainerService: TrainerService
let trainerStore: TrainerStore
let archiveDirectory: string
let books: BookStore
let importingBook = false
let startingBookVoice: AbortSignal | undefined
let bookSession: { id: string; opening?: string; voice?: BookVoice; conversation?: BookConversationBinding } | undefined
let bookAudioEnabled = true
let transferBusy = false
const learningTransfer = new LearningTransfer()
let audioNotebook: LearningNotebook | undefined
function connectArchiveServices(): void {
  books = new BookStore(archiveDirectory)
  if (audioNotebook) audioNotebook.onCardsChanged = undefined
  audioNotebook = store.notebook
  audioNotebook.onCardsChanged = cards => trainerService.audioCache.prepareCards(cards)
}
function prepareStudyAudio(offer: StudyOffer): StudyOffer {
  if (offer.card) trainerService.audioCache.prepareCards([offer.card])
  return offer
}
function syncStudyCards(): void {
  store.syncLearningCards()
  store.notebook.enrichWords((card, history) => wordCardPatch(card, history, learning.lookupLocal(card.title), event => {
    if (!event.source) return undefined
    const live = store.eventsForSession(event.source.sessionId).find(turn => turn.id === event.source!.messageId)
    if (live && !live.isSetup) return live.text
    try {
      const turns = learningTurns(store.getSessionDetail(event.source.sessionId))
      return (event.source.messageId ? turns.find(turn => turn.messageId === event.source!.messageId) : turns[event.source.turnIndex ?? -1])?.text
    } catch { return undefined }
  }))
}
const transferContext = () => ({ store, trainer: trainerStore, archiveDirectory, mediaDirectory: join(app.getPath('userData'), 'trainer', 'media'), preferences: appSettings.practicePreferences(), version: app.getVersion() })
async function transferAction<T>(event: Electron.IpcMainInvokeEvent, action: () => Promise<T>): Promise<T> {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('数据迁移只能由主窗口发起。')
  if (importingBook || transferBusy || activeSession || reviewQueue.busy || trainerService.isBusy || ['starting', 'ending'].includes(practiceController.lifecycle)) throw new Error('请先结束当前练习或训练处理，再迁移数据。')
  transferBusy = true
  try { return await action() } finally { transferBusy = false }
}
const microphoneGate = new MicrophoneGate()
let microphoneShortcut = defaultMicrophoneShortcut
let microphoneShortcutError: string | undefined
let chatgptMicrophoneGateReady = false
let connectionPageFailed = false
let browserLoginTask: Promise<ConnectionState> | undefined

function rendererUrl(page: string): string { return process.env.ELECTRON_RENDERER_URL ? `${process.env.ELECTRON_RENDERER_URL}/${page}` : pathToFileURL(join(__dirname, `../renderer/${page}`)).toString() }
function preloadPath(): string { return join(__dirname, '../preload/preload.js') }
function chatgptMicrophonePreloadPath(): string { return join(__dirname, '../preload/chatgpt-microphone.js') }
function chatgptBrowserProfileDirectory(): string { return join(app.getPath('userData'), 'chatgpt-login-browser') }
function developmentAppIconPath(): string | undefined { return app.isPackaged ? undefined : join(app.getAppPath(), 'resources', 'app-icon-rounded.ico') }
function broadcast(channel: string, payload: unknown): void { for (const window of [mainWindow, overlayWindow]) if (window && !window.isDestroyed()) window.webContents.send(channel, payload) }
function microphoneGateState(): MicrophoneGateState { return microphoneGate.state(Boolean(activeSession), activeMode, microphoneShortcut) }
function state() { return { session: activeSession, settings: subtitle, events, connection, automation: automationStatus, source: activeSource, mode: activeMode, lifecycle: practiceController.lifecycle, microphone: microphoneGateState() } }
function announceAutomation(status: AutomationStatus): void { automationStatus = status; diagnostics?.write('automation', { phase: status.phase, recoverable: status.recoverable }); broadcast('automation:status', status) }
function announceConnection(): void { broadcast('connection:state', connection) }
function announceMicrophone(): void { broadcast('microphone:state', microphoneGateState()) }
function sourceUrl(): string { return CHATGPT_URL }
function assertPracticeStartActive(signal: AbortSignal): void { if (signal.aborted) throw new Error('Practice startup was cancelled.') }

async function sendWebGate(next: boolean): Promise<void> {
  if (activeSource !== 'chatgpt-web') return
  if (!chatHostView || !chatgptMicrophoneGateReady) throw new Error('ChatGPT microphone gate is not ready. Refresh the connection page and try again.')
  await new Promise<void>((resolve, reject) => {
    const requestId = randomUUID()
    const timer = setTimeout(() => { microphoneRequests.delete(requestId); reject(new Error('麦克风切换未获网页确认，请打开 ChatGPT 检查后重试。')) }, 4000)
    microphoneRequests.set(requestId, { resolve: () => { clearTimeout(timer); microphoneRequests.delete(requestId); resolve() }, reject: error => { clearTimeout(timer); microphoneRequests.delete(requestId); reject(error) } })
    chatHostView!.webContents.send('speaksub:microphone-gate', next, requestId)
  })
}

async function applyMicrophoneGate(active: boolean): Promise<MicrophoneGateState> {
  await microphoneGate.set(active, Boolean(activeSession), activeMode, sendWebGate)
  announceMicrophone()
  return microphoneGateState()
}

async function setMicrophoneGate(active: boolean): Promise<MicrophoneGateState> {
  if (startingBookVoice) return microphoneGateState()
  if (bookSession?.voice) {
    if (!active || bookSession.voice.busy) await bookSession.voice.pause()
    else if (practiceController.lifecycle === 'active' && !connection.pageVisible && mainWindow?.isFocused()) {
      mainWindow?.webContents.send('books:voice-shortcut', bookSession.id)
    }
    return microphoneGateState()
  }
  if (companion?.state) { if (active) await companion.resume(); else await companion.pause(); return microphoneGateState() }
  return applyMicrophoneGate(active)
}

function createBookVoice(bookId: string): BookVoice {
  const voice: BookVoice = new BookVoice(bookId, {
    available: () => {
      if (bookSession?.voice !== voice || practiceController.lifecycle !== 'active' || connection.pageVisible || !chatHostView) return false
      const url = chatHostView.webContents.getURL().split(/[?#]/)[0]
      return !!bookSession.conversation?.url && bookSession.conversation.url === url
    },
    pause: async () => {
      await sendWebGate(false)
      microphoneGate.active = false
      announceMicrophone()
    },
    ready: async () => {
      if (!chatgptAutomation) throw new Error('ChatGPT 网页尚未准备好。')
      if (!await chatgptAutomation.isVoiceActive()) {
        const result = await chatgptAutomation.waitForReplyAndStartVoice({ allowWithoutReply: true })
        if (!result.ok) throw new Error(result.message)
      }
    },
    send: async prompt => {
      setupPrompts.add(prompt.replace(/\s+/g, ' ').trim())
      const sent = await chatgptAutomation!.sendCompanionProgress(prompt)
      if (!sent.ok) throw new Error(sent.message)
    },
    unmute: async () => {
      await sendWebGate(true)
      const input = await chatgptAutomation!.ensureVoiceInputActive()
      if (!input.ok) throw new Error(input.message)
      microphoneGate.active = true
      announceMicrophone()
      chatHostView?.webContents.setAudioMuted(!bookAudioEnabled)
    }
  })
  return voice
}

async function prepareTrainerMedia(): Promise<void> {
  const token = randomUUID()
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { mediaStops.delete(token); reject(new Error('视频页未确认停止播放或录音，请回到视频口语页面重试。')) }, 150000)
    mediaStops.set(token, { resolve: () => { clearTimeout(timer); mediaStops.delete(token); resolve() }, reject: error => { clearTimeout(timer); mediaStops.delete(token); reject(error) } })
    mainWindow?.webContents.send('companion:prepare-media', token)
  })
}

async function toggleMicrophoneGate(): Promise<MicrophoneGateState> { return setMicrophoneGate(!microphoneGateState().active) }

function registerMicrophoneShortcut(next: string): string {
  const previous = microphoneShortcut
  const shortcut = replaceGlobalMicrophoneShortcut(globalShortcut, previous, next, () => { void toggleMicrophoneGate().catch((error) => announceAutomation({ phase: 'failed', message: error instanceof Error ? error.message : 'Could not toggle the microphone.', recoverable: true })) })
  microphoneShortcut = shortcut
  microphoneShortcutError = undefined
  announceMicrophone()
  return shortcut
}

function layoutChatHostView(): void {
  if (!mainWindow || !chatHostView || !chatBackgroundWindow) return
  placeChatGPTView(chatHostView, mainWindow, chatBackgroundWindow, connection.pageVisible, CONNECTION_WIDTH)
}

function applyWindowMode(): void {
  if (!mainWindow || !chatHostView) return
  mainWindow.setMinimumSize(1020, 680); mainWindow.setBounds(studioBounds)
  layoutChatHostView()
  if (connection.pageVisible) {
    mainWindow.show(); chatHostView.webContents.focus(); return
  }
  mainWindow.show(); mainWindow.focus()
}

function createChatHostView(): void {
  if (!mainWindow) return
  chatBackgroundWindow = new BaseWindow({ width: 900, height: 860, show: false, skipTaskbar: true, title: 'inspace background practice' })
  chatHostView = new WebContentsView({ webPreferences: { partition: WEB_PRACTICE_PARTITION, preload: chatgptMicrophonePreloadPath(), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  layoutChatHostView()
  const contents = chatHostView.webContents
  contents.setBackgroundThrottling(false)
  contents.setUserAgent(chromeCompatibleUserAgent(process.versions.chrome))
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedConnectionUrl(url)) {
      void loadConnectionUrl(contents, url).catch((error) => {
        announceAutomation({ phase: 'failed', message: error instanceof Error ? error.message : 'Google sign-in could not be opened.', recoverable: true })
      })
    }
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => { if (!isAllowedConnectionUrl(url)) event.preventDefault() })
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (shouldResetMicrophoneGateForNavigation(isMainFrame, isInPlace)) {
      chatgptMicrophoneGateReady = false
      if (bookSession?.voice) {
        contents.setAudioMuted(true)
        microphoneGate.active = false
        announceMicrophone()
      }
    }
    if (isMainFrame) connectionPageFailed = false
  })
  contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!shouldReportConnectionLoadFailure(errorCode, isMainFrame)) return
    connectionPageFailed = true
    diagnostics?.write('connection-load-failed', { errorCode, errorDescription, origin: connectionDiagnosticOrigin(validatedURL) })
    announceAutomation({ phase: 'failed', message: `ChatGPT 页面加载失败：${errorDescription}。请先刷新连接页。`, recoverable: true })
  })
  contents.on('render-process-gone', (_event, details) => {
    connectionPageFailed = true
    diagnostics?.write('connection-renderer-gone', { reason: details.reason, exitCode: details.exitCode })
    announceAutomation({ phase: 'failed', message: 'ChatGPT 页面进程异常退出，请刷新连接页。', recoverable: true })
  })
  contents.on('unresponsive', () => {
    connectionPageFailed = true
    diagnostics?.write('connection-unresponsive')
    announceAutomation({ phase: 'failed', message: 'ChatGPT 页面没有响应，请刷新连接页。', recoverable: true })
  })
  contents.on('responsive', () => { diagnostics?.write('connection-responsive') })
  ipcMain.on('speaksub:microphone-gate:ready', (event, result: { ok?: boolean; message?: string }) => {
    if (event.sender !== chatHostView?.webContents) return
    chatgptMicrophoneGateReady = result?.ok === true
    if (!chatgptMicrophoneGateReady) { announceAutomation({ phase: 'failed', message: result?.message ?? 'ChatGPT 麦克风控制未能启动，请刷新连接页。', recoverable: true }); return }
    event.sender.send('speaksub:microphone-input', appSettings.microphoneInput())
    const webInputActive = startingBookVoice ? false : Boolean(activeSession) && activeSource === 'chatgpt-web' && activeMode === 'voice' ? microphoneGate.active : true
    event.sender.send('speaksub:microphone-gate', webInputActive)
  })
  ipcMain.on('speaksub:microphone-gate:applied', (event, result: { ok?: boolean; message?: string; requestId?: string }) => {
    if (event.sender !== chatHostView?.webContents) return
    const task = result?.requestId ? microphoneRequests.get(result.requestId) : undefined
    if (result?.ok) { task?.resolve(); return }
    task?.reject(new Error(result?.message ?? '麦克风设置未生效。'))
    microphoneGate.end(); announceMicrophone(); announceAutomation({ phase: 'failed', message: result?.message ?? 'ChatGPT 麦克风设置未生效，请重新尝试。', recoverable: true })
  })
  void loadConnectionUrl(chatHostView.webContents, CHATGPT_URL).catch((error) => {
    connectionPageFailed = true
    announceAutomation({ phase: 'failed', message: error instanceof Error ? `无法打开 ChatGPT：${error.message}` : '无法打开 ChatGPT 连接页。', recoverable: true })
  })
  chatgptAutomation = new ChatGPTAutomation(chatHostView.webContents)
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({ ...studioBounds, show: false, frame: false, backgroundColor: '#f7fdfb', title: 'inspace', icon: developmentAppIconPath(), webPreferences: { preload: preloadPath(), contextIsolation: true, sandbox: true, nodeIntegration: false } })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.removeMenu(); mainWindow.loadURL(rendererUrl('index.html'))
  mainWindow.on('move', () => { studioBounds = mainWindow!.getBounds() })
  mainWindow.on('resize', () => { studioBounds = mainWindow!.getBounds(); layoutChatHostView() })
  mainWindow.on('restore', applyWindowMode); mainWindow.on('closed', () => { reviewShutdown = true; closeChatGPTReviewWindows(); studySelector?.cancelAll(); adapter?.stop(); adapter = undefined; chatHostView?.webContents.close(); chatHostView = undefined; chatgptAutomation = undefined; chatBackgroundWindow?.destroy(); chatBackgroundWindow = undefined; overlayWindow?.close() })
}

function createOverlayWindow(): void {
  const bounds = subtitleBounds(screen.getPrimaryDisplay().workArea, undefined, subtitleHeight(subtitle.fontSize, subtitle.maxLines))
  overlayWindow = new BrowserWindow({ ...bounds, transparent: true, frame: false, alwaysOnTop: true, resizable: false, minWidth: 320, minHeight: 100, skipTaskbar: true, hasShadow: false, webPreferences: { preload: preloadPath(), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  overlayWindow.setAlwaysOnTop(true, 'pop-up-menu'); overlayWindow.loadURL(rendererUrl('overlay.html')); overlayWindow.hide(); overlayWindow.webContents.once('did-finish-load', () => setOverlayInteractive(false)); overlayWindow.on('moved', scheduleOverlayBoundsPersistence); overlayWindow.on('resized', scheduleOverlayBoundsPersistence); overlayWindow.on('close', persistOverlayBounds)
}

function scheduleOverlayBoundsPersistence(): void {
  if (overlayBoundsPersistenceTimer) clearTimeout(overlayBoundsPersistenceTimer)
  overlayBoundsPersistenceTimer = setTimeout(() => { overlayBoundsPersistenceTimer = undefined; persistOverlayBounds() }, OVERLAY_BOUNDS_PERSIST_DELAY_MS)
}
function persistOverlayBounds(): void {
  if (overlayBoundsPersistenceTimer) { clearTimeout(overlayBoundsPersistenceTimer); overlayBoundsPersistenceTimer = undefined }
  if (!overlayWindow || overlayWindow.isDestroyed() || subtitle.locked || !subtitle.visible) return
  subtitle = { ...subtitle, bounds: overlayWindow.getBounds() }; persistSubtitle(); broadcast('subtitle:settings', subtitle)
}
function setOverlayInteractive(interactive: boolean): void { overlayWindow?.setIgnoreMouseEvents(!interactive, { forward: true }) }
function persistSubtitle(): void { appSettings?.saveSubtitle(subtitle) }
function showOverlay(): SubtitlePreferences {
  if (overlayWindow) {
    const current = subtitle.bounds ?? overlayWindow.getBounds()
    const bounds = fitSubtitleBounds(current, screen.getDisplayMatching(current).workArea)
    overlayWindow.setBounds(bounds)
    subtitle = { ...subtitle, bounds }
    setOverlayInteractive(false)
    overlayWindow.show()
    overlayWindow.moveTop()
    mainWindow?.focus()
  }
  subtitle = { ...subtitle, visible: true }
  persistSubtitle()
  broadcast('subtitle:settings', subtitle)
  return subtitle
}
function hideOverlay(): SubtitlePreferences {
  subtitle = { ...subtitle, visible: false }
  overlayWindow?.hide()
  persistSubtitle()
  broadcast('subtitle:settings', subtitle)
  return subtitle
}
function reportSubtitleVisibilityError(error: unknown): void {
  diagnostics?.write('subtitle-visibility', { error: error instanceof Error ? error.name : 'unknown' })
}

function handleEvent(event: Omit<TranscriptEvent, 'id' | 'sessionId'>): void {
  if (!activeSession) return
  const previous = events.find(e => e.sourceMessageId === event.sourceMessageId)
  const next: TranscriptEvent = { ...event, id: randomUUID(), sessionId: activeSession.id, trainerContext: previous?.trainerContext ?? pendingContext ?? activeSession.trainerContext ?? companion?.state?.source, isSetup: event.speaker === 'user' && setupPrompts.has(event.text.replace(/\s+/g, ' ').trim()) }
  // Preserve the actual first question in the archive, without the setup instructions.
  if (next.isSetup && bookSession?.opening && bookSession.id === activeSession.id) {
    next.text = bookSession.opening
    next.isSetup = false
  }
  events = mergeTranscriptEvent(events, next); store.upsertEvent(next); broadcast('transcript:event', next)
  diagnostics?.write('transcript', { sessionId: activeSession.id, speaker: next.speaker, status: next.status, characters: next.text.length, total: events.length })
}

function stopSessionCheckpoint(flush = false): void { sessionCheckpoint?.stop(flush); sessionCheckpoint = undefined }
function beginSession(profile: PracticeProfile): PracticeSession {
  events = []
  activeSetupPrompt = buildPracticePrompt(profile)
  setupPrompts.clear(); setupPrompts.add(activeSetupPrompt.replace(/\s+/g, ' ').trim())
  activeSession = store.createSession(profile)
  sessionCheckpoint = new SessionCheckpoint(() => { if (activeSession) store.flushSession(activeSession.id) })
  sessionCheckpoint.start()
  return activeSession
}

function beginWebAdapter(): void {
  if (!chatHostView) throw new Error('网页练习窗口尚未准备好，请稍后重试。')
  const unsupported = () => announceAutomation({ phase: 'failed', message: '暂时无法读取 ChatGPT 字幕，正在尝试恢复。请打开连接页检查登录和网络状态。', recoverable: true })
  adapter = new ChatGPTAdapter(chatHostView.webContents, handleEvent, unsupported)
  adapter.start()
}

async function prepareWebPractice(topic: string, level: string | undefined, strength: CorrectionStrength, mode: PracticeMode, focus: string | undefined, prompt: string | undefined, signal: AbortSignal, cards: LearningCard[] = [], trainerContext?: CompanionSource, bookOpening?: string | BookVoice) {
  assertPracticeStartActive(signal)
  if (!connection.providers['chatgpt-web']) throw new Error('请先在连接页登录 ChatGPT。')
  const automation = chatgptAutomation
  if (!automation) throw new Error('网页练习窗口尚未准备好，请稍后重试。')
  // Ordinary practice needs the same foreground input/first-use dialogs as
  // companion practice. Keep failures inspectable instead of hiding the page.
  setConnection({ pageVisible: true })
  announceAutomation({ phase: 'filling-prompt', message: '正在创建新的 ChatGPT 练习。' })
  const newChat = await automation.startNewChat(); if (!newChat.ok) throw new Error(newChat.message)
  assertPracticeStartActive(signal)
  announceAutomation({ phase: 'filling-prompt', message: '正在等待 ChatGPT 输入框并发送提示词。' })
  const profile = parsePracticeProfile({ topic, level, correctionStrength: strength, source: 'chatgpt-web', mode, focus, prompt, trainerContext })
  const session = beginSession(profile)
  bookSession = bookOpening instanceof BookVoice ? {
    id: session.id,
    voice: bookOpening,
    conversation: new BookConversationBinding(
      () => automation.captureConversationUrl(),
      () => chatHostView?.webContents.getURL() ?? '',
    ),
  } :
    bookOpening ? { id: session.id, opening: bookOpening } : undefined
  if (bookOpening instanceof BookVoice) bookAudioEnabled = true
  beginWebAdapter()
  const captureChat = async () => {
    const binding = bookSession?.voice && bookSession.id === session.id ? bookSession.conversation : undefined
    if (binding) {
      const url = await binding.wait()
      if (signal.aborted || activeSession?.id !== session.id) return
      if (!url) return '未能记录本次对话地址，但仍可继续练习。'
      chatMarker.write(url)
      void automation.captureConversationTitle(url).then(title => {
        if (title) chatMarker.setTitle(url, title)
      }).catch(() => undefined)
      return undefined
    }
    const capture = await automation.captureConversationUrl()
    if (signal.aborted || activeSession?.id !== session.id) return
    if (capture.ok && capture.conversationUrl) {
      const url = capture.conversationUrl
      chatMarker.write(url)
      void automation.captureConversationTitle(url).then(title => {
        if (title) chatMarker.setTitle(url, title)
      }).catch(() => undefined)
    }
    return capture.ok ? undefined : capture.message
  }
  try {
    if (cards.length) store.notebook.bindPractice(session.id, cards)
    const startupPrompt = buildPracticePrompt(profile)
    const sent = await automation.fillAndSendPrompt(startupPrompt)
    assertPracticeStartActive(signal)
    if (!sent.ok) {
      diagnostics?.write('composer-startup-unconfirmed', sent.diagnostics ?? {})
      announceAutomation({ phase: 'failed', message: sent.message, recoverable: true }); throw new Error(sent.message)
    }
    announceAutomation({ phase: 'waiting-for-reply', message: '提示词已发送，正在等待 ChatGPT 回复。' })
    if (mode === 'text') {
      const warning = await captureChat().catch(() => '未能记录本次对话地址，但仍可继续练习。')
      assertPracticeStartActive(signal)
      setConnection({ pageVisible: false }); announceAutomation({ phase: 'idle', message: 'ChatGPT 文字练习已准备好。' })
      return { session, voiceStarted: false, source: 'chatgpt-web' as const, mode, warning }
    }
    if (bookOpening instanceof BookVoice) {
      bookSession?.conversation?.sync()
      // A new web document installs a fresh gate. Require its acknowledgement
      // before the first voice click can create a microphone stream.
      await bookOpening.pause()
      assertPracticeStartActive(signal)
    }
    const voice = await automation.waitForReplyAndStartVoice({ allowWithoutReply: Boolean(trainerContext), startupPrompt }).catch((error) => ({ ok: false, message: error instanceof Error ? error.message : 'ChatGPT 语音未能启动，请打开连接页检查。' }))
    assertPracticeStartActive(signal)
    if (bookSession?.voice) bookSession.conversation?.sync()
    if (!voice.ok) { setConnection({ pageVisible: true }); void automation.describeVoicePage().then(details => diagnostics?.write('voice-startup-unconfirmed', details)).catch(() => undefined); announceAutomation({ phase: 'failed', message: voice.message, recoverable: true }); return { session, voiceStarted: false, source: 'chatgpt-web' as const, mode, warning: voice.message } }
    setConnection({ pageVisible: false })
    void captureChat().catch(() => undefined)
    announceAutomation({ phase: 'voice-started', message: voice.message }); return { session, voiceStarted: true, source: 'chatgpt-web' as const, mode }
  } catch (error) {
    if (activeSession?.id === session.id) {
      adapter?.stop(); adapter = undefined; stopSessionCheckpoint(true); store.abortSession(session.id); activeSession = undefined; bookSession = undefined
    }
    throw error
  }
}

function setConnection(next: Partial<ConnectionState>): ConnectionState { connection = { ...connection, ...next }; connection.ready = connection.providers[connection.activeProvider]; applyWindowMode(); announceConnection(); return connection }

async function chooseArchiveDirectory(): Promise<string | undefined> {
  if (importingBook || activeSession || reviewQueue.busy || trainerService?.isBusy) throw new Error('请先结束当前练习或取消训练处理，再更改记录文件夹。')
  const options: OpenDialogOptions = { title: '选择学习记录文件夹', defaultPath: archiveDirectory, properties: ['openDirectory', 'createDirectory'] }
  const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
  const directory = result.filePaths[0]
  if (result.canceled || !directory) return undefined
  if (transferBusy || importingBook || activeSession || reviewQueue.busy || trainerService?.isBusy) throw new Error('当前有学习或迁移任务，请稍后再切换目录。')
  archiveDirectory = directory
  store = new SpeakSubStore(archiveDirectory)
  connectArchiveServices()
  trainerStore = new TrainerStore(join(archiveDirectory, 'trainer'))
  appSettings.setArchiveDirectory(archiveDirectory)
  return archiveDirectory
}

async function completeConnection(): Promise<ConnectionState> {
  const source = connection.activeProvider
  if (!chatHostView || !isCurrentConnectionPage(chatHostView.webContents.getURL(), source)) throw new Error('请先打开 ChatGPT 连接页。')
  const blocker = await chatgptAutomation?.pageBlocker()
  if (blocker) throw new Error(blocker)
  const authenticated = await chatgptAutomation?.isAuthenticated()
  if (!authenticated) throw new Error('未检测到有效的 ChatGPT 登录会话，请重新登录。')
  const ready = await chatgptAutomation?.isReady()
  if (!ready) throw new Error('未找到 ChatGPT 输入框，请完成登录后重试。')
  appSettings.setProviderReady(source, true)
  return setConnection(appSettings.connection(source, false))
}

async function clearEmbeddedWebConnectionLogin(): Promise<ConnectionState> {
  if (activeSession || reviewQueue.busy) throw new Error('请先结束当前练习，再重置登录状态。')
  const webSession = session.fromPartition(WEB_PRACTICE_PARTITION)
  const cookies = await webSession.cookies.get({})
  const targets = cookies.flatMap((cookie) => {
    const url = connectionLoginCookieUrl(cookie)
    return url ? [{ url, name: cookie.name }] : []
  })
  await Promise.all(targets.map(({ url, name }) => webSession.cookies.remove(url, name)))
  await Promise.all([
    webSession.clearStorageData({ origin: 'https://accounts.google.com' }),
    webSession.clearStorageData({ origin: 'https://auth.openai.com' }),
    webSession.clearStorageData({ origin: 'https://chatgpt.com' })
  ])
  webSession.flushStorageData()
  appSettings.setProviderReady('chatgpt-web', false)
  const next = setConnection(appSettings.connection('chatgpt-web', true))
  if (chatHostView) await loadConnectionUrl(chatHostView.webContents, CHATGPT_URL)
  return next
}

async function clearWebConnectionLogin(): Promise<ConnectionState> {
  studySelector?.cancelAll()
  if (activeSession || reviewQueue.busy) throw new Error('请先结束当前练习，再清除缓存并重新登录 ChatGPT。')
  const webSession = session.fromPartition(WEB_PRACTICE_PARTITION)
  await clearConnectionCaches(webSession)
  const next = await clearEmbeddedWebConnectionLogin()
  await clearSavedChatGptBrowserLogin(chatgptBrowserProfileDirectory())
  return next
}

async function reloadWebConnectionPage(): Promise<void> {
  if (activeSession || reviewQueue.busy) throw new Error('请先结束当前练习，再刷新 ChatGPT 连接页。')
  if (!chatHostView) throw new Error('ChatGPT 连接页尚未准备好。')
  connectionPageFailed = false
  announceAutomation({ phase: 'idle', message: '正在绕过缓存刷新 ChatGPT 连接页。' })
  try {
    await reloadConnectionPage(chatHostView.webContents, CHATGPT_URL)
  } catch (error) {
    connectionPageFailed = true
    throw error
  }
}

async function importWebConnectionLogin(): Promise<ConnectionState> {
  if (activeSession || reviewQueue.busy) throw new Error('请先结束当前练习，再重新登录 ChatGPT。')
  if (browserLoginTask) return browserLoginTask
  const loginStartedAt = Date.now()
  browserLoginTask = (async () => {
    await clearEmbeddedWebConnectionLogin()
    const webSession = session.fromPartition(WEB_PRACTICE_PARTITION)
    const imported = await importChatGptLoginFromBrowser(webSession, chatgptBrowserProfileDirectory())
    diagnostics?.write('chatgpt-browser-login', { cookieCount: imported.cookieCount, skippedCookieCount: imported.skippedCookieCount, durationMs: Date.now() - loginStartedAt })
    if (chatHostView && imported.userAgent && !/Electron|HeadlessChrome/i.test(imported.userAgent)) {
      chatHostView.webContents.setUserAgent(imported.userAgent)
    }
    if (chatHostView) await loadConnectionUrl(chatHostView.webContents, CHATGPT_URL)
    let ready = false
    const deadline = Date.now() + 20_000
    while (!ready && Date.now() < deadline) {
      try {
        const authenticated = await chatgptAutomation?.isAuthenticated() ?? false
        ready = authenticated && (await chatgptAutomation?.isReady() ?? false)
      } catch {
        ready = false
      }
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 500))
    }
    appSettings.setProviderReady('chatgpt-web', ready)
    if (!ready) throw new Error('Google 登录已完成，但 inspace 没有检测到有效的 ChatGPT 会话。请重试登录。')
    return setConnection(appSettings.connection('chatgpt-web', true))
  })()
  try {
    return await browserLoginTask
  } catch (error) {
    diagnostics?.write('chatgpt-browser-login-failed', { durationMs: Date.now() - loginStartedAt, message: error instanceof Error ? error.message : String(error) })
    throw error
  } finally {
    browserLoginTask = undefined
  }
}

async function sendPracticeMessage(message: string): Promise<void> {
  const text = z.string().trim().min(1).max(10_000).parse(message)
  if (!activeSession || activeMode !== 'text' || practiceController.lifecycle !== 'active') throw new Error('请先开始文字练习。')
  return textReplies.replace(async () => ({
    promise: (async () => {
      if (!chatgptAutomation || practiceController.lifecycle !== 'active') throw new Error('练习已经结束。')
      await chatgptAutomation.stopGenerating()
      const result = await chatgptAutomation.fillAndSendPrompt(text)
      if (!result.ok) throw new Error(result.message)
    })(), interrupt: () => undefined
  }))
}

async function askWebReview(prompt: string): Promise<unknown> {
  if (!connection.ready) throw new Error('请先连接 ChatGPT 网页，再生成复盘。')
  return requestChatGPTReview(prompt, WEB_PRACTICE_PARTITION)
}

async function generateArchivedReview(sessionId: string, afterArchive?: Promise<void>) {
  return reviewQueue.run(sessionId, async () => {
    await afterArchive
    if (reviewShutdown) throw new Error('应用正在退出，复盘未完成。')
    const detail = store.getSessionDetail(sessionId)
    if (detail.status !== 'completed') throw new Error('只有已完成的练习可以生成复盘。')
    const result = await learning.reviewWithSentences(store.readArchivedSessionMarkdown(sessionId), detail.correctionStrength, detail.favoriteWords, detail.favoriteSentences ?? [], { cards: store.notebook.reviewCards(sessionId), turns: learningTurns(detail) })
    const saved = store.saveArchivedReview(sessionId, result.review, result.sentenceAnalyses)
    store.syncLearningCards()
    const warnings = store.notebook.applyAI(saved, result.cardUpdates ?? [])
    return { saved, warning: warnings.length ? '对话复盘已保存。' + warnings.join('\n') : undefined }
  })
}

function installIpc(): void {
  const handle: typeof ipcMain.handle = (name, action) => ipcMain.handle(name, (event, ...args) => {
    if (name.startsWith('books:') && (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)) throw new Error('请在主窗口使用书籍精读。')
    if ((name.startsWith('companion:') || name.startsWith('subtitle:')) && ((event.sender !== mainWindow?.webContents && event.sender !== overlayWindow?.webContents) || event.senderFrame !== event.sender.mainFrame)) throw new Error('该接口只允许应用窗口使用。')
    if (transferBusy && !name.startsWith('window:') && !name.startsWith('app:')) throw new Error('数据迁移正在处理，请稍后再操作。')
    return action(event, ...args)
  })
  const methodAction = <T>(event: Electron.IpcMainInvokeEvent, action: () => T): T => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('请在主窗口打开学习方法。')
    return action()
  }
  handle('methodology:list', event => methodAction(event, () => methodology.list()))
  handle('methodology:save', (event, input) => methodAction(event, () => methodology.save(saveMethodSchema.parse(input))))
  handle('methodology:annotate', (event, id, input) => methodAction(event, () => methodology.annotate(z.string().min(1).max(100).parse(id), methodAnnotationSchema.parse(input))))
  handle('methodology:remove', (event, id, revision) => methodAction(event, () => methodology.remove(z.string().uuid().parse(id), z.number().int().nonnegative().parse(revision))))
  handle('methodology:open-source', (event, url) => methodAction(event, () => shell.openExternal(methodUrlSchema.parse(url))))
  handle('study:settings', event => methodAction(event, () => selectorSettings.get()))
  handle('study:settings:save', (event, input) => methodAction(event, () => { const saved=selectorSettings.save(saveSelectorSettingsSchema.parse(input));studySelector.cancelAll();return saved }))
  handle('study:preview', event => methodAction(event, () => {syncStudyCards();return studySelector.preview()}))
  handle('study:start', event => methodAction(event, () => {syncStudyCards();return prepareStudyAudio(studySelector.start())}))
  handle('study:refine', (event, id) => methodAction(event, async () => prepareStudyAudio(await studySelector.refine(z.string().uuid().parse(id)))))
  handle('study:next', (event, id) => methodAction(event, () => prepareStudyAudio(studySelector.next(z.string().uuid().parse(id)))))
  handle('study:act', (event, id, action) => methodAction(event, () => studySelector.act(z.string().uuid().parse(id),studyActionSchema.parse(action))))
  handle('study:end', (event, id) => methodAction(event, () => studySelector.end(z.string().uuid().parse(id))))
  handle('study:stats', event => methodAction(event, () => selectorStats(store.notebook.snapshot().events)))
  handle('study:peek', (event, id) => methodAction(event, () => {
    const card=store.notebook.cardsForPractice([z.string().uuid().parse(id)])[0]
    trainerService.audioCache.prepareCards([card])
    if(card.status==='learning')store.notebook.recordStudy(card.id,card.revision,{runId:randomUUID(),offerId:randomUUID(),action:'viewed',requestedProvider:'local',usedProvider:'local',activity:'understand',reason:'用户主动查看卡片。',evidenceIds:[],selectorVersion:'balanced-1'})
  }))
  handle('learning:transfer:export', event => transferAction(event, async () => {
    const chosen = await dialog.showSaveDialog(mainWindow!, { title: '导出学习迁移包', defaultPath: `inspace-learning-${new Date().toISOString().slice(0, 10)}.zip`, filters: [{ name: '学习迁移包', extensions: ['zip'] }] })
    if (chosen.canceled || !chosen.filePath) return
    return learningTransfer.export(transferContext(), chosen.filePath)
  }))
  handle('learning:transfer:preview', event => transferAction(event, async () => {
    const chosen = await dialog.showOpenDialog(mainWindow!, { title: '检查学习迁移包', properties: ['openFile'], filters: [{ name: '学习迁移包', extensions: ['zip'] }] })
    if (chosen.canceled) return
    return learningTransfer.preview(transferContext(), chosen.filePaths[0])
  }))
  handle('learning:transfer:cancel', (event, token) => transferAction(event, () => learningTransfer.cancel(z.string().uuid().parse(token))))
  handle('learning:transfer:import', (event, token, usePreferences) => transferAction(event, () => learningTransfer.import(transferContext(), z.string().uuid().parse(token), z.boolean().parse(usePreferences), (directory, preferences) => {
    const nextStore = new SpeakSubStore(directory), nextTrainer = new TrainerStore(join(directory, 'trainer'))
    appSettings.activateArchive(directory, preferences)
    archiveDirectory = directory; store = nextStore; trainerStore = nextTrainer
    connectArchiveServices()
  })))
  handle('app:version', () => app.getVersion())
  handle('app:state', () => state())
  handle('update:check', (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('更新检查只能由主窗口发起。')
    return updateService.check()
  })
  handle('update:download-and-install', (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('更新下载只能由主窗口发起。')
    return updateService.downloadAndInstall((progress) => {
      if (!event.sender.isDestroyed()) event.sender.send('update:progress', progress)
    })
  })
  handle('update:open-release', (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('更新页面只能由主窗口打开。')
    return updateService.openRelease()
  })
  handle('connection:complete', () => completeConnection())
  handle('connection:clear-web-login', (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('请在主窗口重置登录状态。')
    return clearWebConnectionLogin()
  })
  handle('connection:reload', (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('请在主窗口刷新连接页。')
    return reloadWebConnectionPage()
  })
  handle('connection:import-browser-login', (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('请在主窗口启动浏览器登录。')
    return importWebConnectionLogin()
  })
  handle('connection:show', () => {
    activeSource = 'chatgpt-web'
    const next = setConnection(appSettings.connection('chatgpt-web', true))
    if (chatHostView && (connectionPageFailed || !isCurrentConnectionPage(chatHostView.webContents.getURL(), 'chatgpt-web'))) {
      connectionPageFailed = false
      void loadConnectionUrl(chatHostView.webContents, sourceUrl()).catch((error) => {
        connectionPageFailed = true
        announceAutomation({ phase: 'failed', message: error instanceof Error ? `无法打开 ChatGPT：${error.message}` : '无法打开连接页。', recoverable: true })
      })
    }
    return next
  })
  handle('connection:clear-pending-cleanup', () => {
    chatMarker.clear()
    announceAutomation({ phase: 'idle', message: '上一轮练习标记已清除，可以开始新练习。' })
  })
  handle('connection:hide', () => setConnection({ pageVisible: false }))
  handle('window:minimize', (event) => { if (event.sender === mainWindow?.webContents) mainWindow.minimize() })
  handle('window:toggle-maximize', (event) => {
    if (event.sender !== mainWindow?.webContents) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  handle('window:close', (event) => { if (event.sender === mainWindow?.webContents) mainWindow.close() })
  handle('practice:start', (_event, input: unknown, cardInput: unknown) => startPracticeWithSubtitles(() => practiceController.start(async (signal) => {
    const preferences = practicePreferencesSchema.parse(input)
    const request = cardInput === undefined ? undefined : cardPracticeSchema.parse(cardInput)
    if (request) store.syncLearningCards()
    const cards = request ? store.notebook.cardsForPractice(request.cardIds) : []
    const prompt = buildPracticeStartPrompt(preferences, request ? { cards, request, interests: store.notebook.interests() } : undefined)
    const profile = parsePracticeProfile({ topic: cards.length ? `卡片练习 · ${cards[0].title.slice(0, 35)}` : preferences.activity === 'daily' ? '日常生活聊天' : preferences.activity === 'debate' ? '两方辩论' : '自由主题与材料', correctionStrength: preferences.coaching.correctionScope === 'essential' ? 'light' : 'normal', source: 'chatgpt-web', mode: preferences.mode, prompt })
    activeSource = 'chatgpt-web'; activeMode = profile.mode
    appSettings.setPracticePreferences(preferences)
    microphoneGate.start(profile.mode)
    if (profile.mode === 'voice') chatHostView?.webContents.send('speaksub:microphone-gate', microphoneGate.active)
    announceMicrophone()
    assertPracticeStartActive(signal)
    return prepareWebPractice(profile.topic, profile.level, profile.correctionStrength, profile.mode, undefined, profile.prompt, signal, cards)
  }, () => activeSession ? { session: activeSession, voiceStarted: automationStatus.phase === 'voice-started', source: activeSource, mode: activeMode } : undefined), showOverlay, reportSubtitleVisibilityError))
  handle('books:list', () => books.list())
  handle('books:import', async () => {
    if (importingBook) throw new Error('已有书籍正在导入。')
    importingBook = true
    try {
      const file = await dialog.showOpenDialog({ title: '导入英文书籍', properties: ['openFile'], filters: [{ name: 'EPUB 电子书', extensions: ['epub'] }] })
      if (!file.canceled && file.filePaths.length) return await books.importEpub(file.filePaths[0])
    } finally { importingBook = false }
  })
  handle('books:chapter', (_event, id, chapter) => books.chapter(id, chapter))
  handle('books:save', (_event, value) => books.progress(value))
  handle('books:edit', (_event, at, change) => {
    if (bookSession?.voice || startingBookVoice) throw new Error('请先结束语音陪读再调整分句。')
    return books.edit(at, change)
  })
  handle('books:favorite', (_event, at, term) => { store.notebook.captureBook(books.source(at), term) })
  handle('books:remove', (_event, id) => {
    if (importingBook || activeSession) throw new Error('请先完成导入或结束语音陪读。')
    books.remove(id)
  })
  handle('books:start-voice', (_event, at) => {
    if (activeSession || transferBusy || ['starting', 'ending'].includes(practiceController.lifecycle)) throw new Error('请先结束当前对话。')
    const source = books.source(at)
    return startPracticeWithSubtitles(() => practiceController.start(async signal => {
      startingBookVoice = signal
      activeSource = 'chatgpt-web'
      activeMode = 'voice'
      microphoneGate.active = false
      announceMicrophone()
      const voice = createBookVoice(source.id)
      try {
        return await prepareWebPractice('语音精读 · ' + source.title.slice(0, 60), undefined, 'light', 'voice', undefined,
          resolveBookVoiceOpening(appSettings.practicePreferences().promptOverrides), signal, [], undefined, voice)
      } finally { if (startingBookVoice === signal) startingBookVoice = undefined }
    }, () => undefined), showOverlay, reportSubtitleVisibilityError)
  })
  const currentVoice = (id: unknown) => {
    if (!bookSession?.voice || bookSession.id !== id || activeSession?.id !== id) throw new Error('书籍语音讨论已结束。')
    return bookSession.voice
  }
  handle('books:talk', async (_event, id, at) => {
    const voice = currentVoice(id)
    const revision = voice.revision
    const binding = bookSession?.conversation
    const sessionId = activeSession?.id
    if (!binding) throw new Error('尚未确认 ChatGPT 对话地址，麦克风保持静音。请稍后重试。')
    const conversation = binding.url ?? await binding.wait()
    if (activeSession?.id !== sessionId || bookSession?.voice !== voice || bookSession.conversation !== binding) throw new Error('书籍语音讨论已结束。')
    if (voice.revision !== revision) throw new Error('开麦已取消，请回到原书和原对话重试。')
    if (!conversation) throw new Error('尚未确认 ChatGPT 对话地址，麦克风保持静音。请稍后重试。')
    return voice.resume(books.resolve(at))
  })
  handle('books:mute', (_event, id) => currentVoice(id).pause())
  handle('books:context', async (_event, id, at) => {
    const voice = currentVoice(id)
    const binding = bookSession?.conversation
    const sessionId = activeSession?.id
    if (!binding) throw new Error('尚未确认 ChatGPT 对话地址，暂时无法同步。')
    const conversation = binding.url ?? await binding.wait()
    if (activeSession?.id !== sessionId || bookSession?.voice !== voice || bookSession.conversation !== binding) throw new Error('书籍语音讨论已结束。')
    if (!conversation) throw new Error('尚未确认 ChatGPT 对话地址，暂时无法同步。')
    return voice.context(books.resolve(at))
  })
  handle('books:audio', (_event, id, enabled, temporary = false) => {
    currentVoice(id)
    if (!temporary) bookAudioEnabled = enabled
    chatHostView?.webContents.setAudioMuted(!enabled)
  })
  handle('practice:preferences:get', () => appSettings.practicePreferences())
  handle('companion:state', () => companion.state)
  handle('companion:start', (event, request) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('请在视频页开启陪练。')
    return companion.start(request)
  })
  handle('companion:context', (event, request) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('请在视频页更新讨论句子。')
    return companion.context(request)
  })
  handle('companion:pause', () => companion.pause())
  handle('companion:resume', () => companion.resume())
  handle('companion:media-stopped', (event, token: string, error?: string) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('无效的媒体确认。')
    const task = mediaStops.get(z.string().uuid().parse(token))
    if (error) task?.reject(new Error(z.string().max(500).parse(error))); else task?.resolve()
  })
  handle('practice:preferences:save', (_event, preferences) => appSettings.setPracticePreferences(preferences))
  handle('practice:sendMessage', (_event, message: string) => sendPracticeMessage(message))
  handle('microphone:toggle', () => toggleMicrophoneGate())
  handle('microphone:set', (_event, active: boolean) => setMicrophoneGate(z.boolean().parse(active)))
  handle('microphone:shortcut:save', (_event, shortcut: string) => { const saved = registerMicrophoneShortcut(z.string().max(80).parse(shortcut)); appSettings.setMicrophoneShortcut(saved); return saved })
  handle('microphone:input:get', () => appSettings.microphoneInput())
  handle('microphone:input:save', (_event, input) => {
    if (activeSession) throw new Error('请先结束练习，再切换语音输入设备。')
    const saved = appSettings.setMicrophoneInput(input)
    chatHostView?.webContents.send('speaksub:microphone-input', saved)
    return saved
  })
  handle('practice:cancel-start', async () => {
    const cancelled = practiceController.cancelStart()
    if (!cancelled) return
    startingBookVoice = undefined
    chatHostView?.webContents.stop()
    if (chatHostView) void loadConnectionUrl(chatHostView.webContents, CHATGPT_URL).catch(() => undefined)
    adapter?.stop(); adapter = undefined; stopSessionCheckpoint(true)
    if (activeSession) store.abortSession(activeSession.id)
      activeSession = undefined; bookSession = undefined; bookAudioEnabled = true; events = []; companion.clear(); microphoneGate.end(); announceMicrophone()
    announceAutomation({ phase: 'idle', message: '已取消启动。' })
  })
  handle('practice:end', () => endPracticeWithSubtitles(async () => {
    const result = await practiceController.end(async () => {
      // A disconnected provider must not prevent local archiving. The normal
      // stopVoiceAndWait path below still checks termination and warns on failure.
      await bookSession?.voice?.settle().catch(() => undefined)
      await companion.settle()
      await textReplies.interruptAndSettle()
      const session = activeSession!
      let voiceStopped = activeMode !== 'voice' || Boolean(companion.state && !companion.state.voiceReady); let voiceWarning: string | undefined
      if (!voiceStopped) {
        announceAutomation({ phase: 'stopping-voice', message: '正在结束 ChatGPT 语音…' })
        const stopped = await chatgptAutomation?.stopVoiceAndWait().catch(() => undefined)
        voiceStopped = stopped?.ok === true
        voiceWarning = voiceStopped ? undefined : '请在 ChatGPT 网页中手动结束语音。对话会先保存。'
      }
      await adapter?.flush?.()
      adapter?.stop(); adapter = undefined; stopSessionCheckpoint(true)
      const ended = store.endSession(session)
      if (!store.finalizeSession(ended.id)) throw new Error('未能归档这次对话，请重试保存。')
      let error = voiceWarning
      try { store.syncLearningCards() }
      catch { error = [error, '对话已保存，学习卡片同步失败。'].filter(Boolean).join('\n') }
      activeSession = undefined; companion.clear(); microphoneGate.end(); announceMicrophone()
      setConnection({ pageVisible: false })
      announceAutomation({ phase: 'idle', message: '本次练习已保存。' })
      // A book question is archived locally without a second automatic web request.
      const reviewPending = voiceStopped && bookSession?.id !== session.id
      bookSession = undefined
      bookAudioEnabled = true
      if (reviewPending) {
        // Reserve the shared ChatGPT view now. Let the end result reach the UI
        // before starting a review that can take much longer than the archive.
        const afterArchive = new Promise<void>(resolve => setImmediate(resolve))
        void generateArchivedReview(ended.id, afterArchive).then(({ saved, warning }) => {
          broadcast('practice:reviewed', { sessionId: ended.id, review: saved.review, error: warning })
        }, error => {
          broadcast('practice:reviewed', { sessionId: ended.id, error: error instanceof Error ? error.message : '复盘失败，可在学习页重试。' })
        })
      }
      return { session: ended, reviewPending, error, voiceStopped, voiceWarning }
    }, () => Boolean(activeSession))
    broadcast('practice:ended', result)
    return result
  }, hideOverlay, reportSubtitleVisibilityError))
  handle('subtitle:update', (_event, input: Partial<SubtitlePreferences>) => {
    const wasLocked = subtitle.locked
    const wasVisible = subtitle.visible
    subtitle = parseSubtitleUpdate(subtitle, input)
    if (overlayWindow && subtitle.bounds && subtitle.bounds.height < subtitleMinimumHeight(subtitle.fontSize)) {
      subtitle = { ...subtitle, bounds: fitSubtitleBounds({ ...subtitle.bounds, height: subtitleMinimumHeight(subtitle.fontSize) }, screen.getDisplayMatching(subtitle.bounds).workArea) }
      overlayWindow.setBounds(subtitle.bounds!)
    }
    if (wasLocked !== subtitle.locked) setOverlayInteractive(false)
    if (!wasVisible && subtitle.visible) return showOverlay()
    if (wasVisible && !subtitle.visible) return hideOverlay()
    persistSubtitle()
    broadcast('subtitle:settings', subtitle)
    return subtitle
  })
  handle('subtitle:toggle', () => subtitle.visible ? hideOverlay() : showOverlay())
  handle('subtitle:wallpaper', async () => {
    const selected = await dialog.showOpenDialog({ title: '选择字幕壁纸', properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
    if (selected.canceled || !selected.filePaths[0]) return subtitle
    const id = wallpapers.import(selected.filePaths[0], bytes => {
      let image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty()) throw new Error('无法读取这张图片，请选择 PNG、JPG 或 WebP。')
      const size = image.getSize()
      if (size.width * size.height > 50_000_000) throw new Error('图片像素过大，请先缩小后再导入。')
      if (Math.max(size.width, size.height) > 3840) image = image.resize(size.width >= size.height ? { width: 3840 } : { height: 3840 })
      return image.toPNG()
    })
    subtitle = parseSubtitleUpdate(subtitle, { wallpaper: { id, position: 50, shade: .35, blur: 2, opacity: 1 }, lineOpacity: subtitle.lineOpacity ?? .72 })
    persistSubtitle(); broadcast('subtitle:settings', subtitle); return subtitle
  })
  handle('subtitle:interactive', (_event, interactive: boolean) => setOverlayInteractive(z.boolean().parse(interactive)))
  handle('subtitle:move', (_event, origin, deltaX: number, deltaY: number) => { const parsedOrigin = z.object({ x: z.number(), y: z.number(), width: z.number().min(320), height: z.number().min(100) }).parse(origin); const dx = z.number().min(-10_000).max(10_000).parse(deltaX); const dy = z.number().min(-10_000).max(10_000).parse(deltaY); if (!overlayWindow || subtitle.locked) return subtitle; const bounds = { ...parsedOrigin, x: parsedOrigin.x + dx, y: parsedOrigin.y + dy }; overlayWindow.setBounds(bounds); subtitle = { ...subtitle, bounds: overlayWindow.getBounds() }; broadcast('subtitle:settings', subtitle); scheduleOverlayBoundsPersistence(); return subtitle })
  handle('subtitle:resize', (_event, direction: ResizeDirection, origin, deltaX: number, deltaY: number) => { const parsedDirection = z.enum(['top', 'right', 'bottom', 'left', 'top-left', 'top-right', 'bottom-left', 'bottom-right']).parse(direction); const parsedOrigin = z.object({ x: z.number(), y: z.number(), width: z.number().min(320), height: z.number().min(100) }).parse(origin); const dx = z.number().min(-10_000).max(10_000).parse(deltaX); const dy = z.number().min(-10_000).max(10_000).parse(deltaY); if (!overlayWindow || subtitle.locked) return subtitle; const bounds = fitSubtitleBounds(resizeBounds(parsedOrigin, parsedDirection, dx, dy, 320, subtitleMinimumHeight(subtitle.fontSize)), screen.getDisplayMatching(parsedOrigin).workArea); overlayWindow.setBounds(bounds); subtitle = { ...subtitle, bounds: overlayWindow.getBounds() }; broadcast('subtitle:settings', subtitle); scheduleOverlayBoundsPersistence(); return subtitle })
  handle('learning:lookup', (_event, selection: string, sentence?: string) => learning.lookup(z.string().trim().min(1).max(500).parse(selection), sentence ? z.string().max(10_000).parse(sentence) : undefined))
  const dictionaryWindow = (event: Electron.IpcMainInvokeEvent): boolean => (event.sender === mainWindow?.webContents || event.sender === overlayWindow?.webContents) && event.senderFrame === event.sender.mainFrame
  handle('dictionary:lookup', (event, query: string, sentence?: string) => {
    if (!dictionaryWindow(event)) throw new Error('该接口只允许应用窗口使用。')
    return learning.lookupDictionary(z.string().trim().min(1).max(500).parse(query), sentence ? z.string().max(10_000).parse(sentence) : undefined)
  })
  handle('dictionary:audio', (event, request) => {
    if (!dictionaryWindow(event) || !dictionaryManager) throw new Error('该接口只允许应用窗口使用。')
    return dictionaryManager.audio({ audioKey: z.string().max(256).parse(request?.audioKey ?? '') })
  })
  handle('dictionary:status', event => methodAction(event, () => {
    if (!dictionaryManager) throw new Error('词典服务尚未就绪。')
    return dictionaryManager.status()
  }))
  handle('dictionary:import', (event, kind) => methodAction(event, async () => {
    if (!dictionaryManager) throw new Error('词典服务尚未就绪。')
    const assetKind = z.enum(['text', 'audio', 'examples']).parse(kind)
    const chosen = await dialog.showOpenDialog(mainWindow!, {
      title: assetKind === 'text' ? '导入文字词库（Open Learner Dict SQLite）' : assetKind === 'audio' ? '导入离线发音（单词与短语 MDD）' : '导入例句与搭配音频（MDD）',
      properties: ['openFile'],
      filters: assetKind === 'text'
        ? [{ name: 'Open Learner Dict 文字词库', extensions: ['sqlite', 'sqlite3', 'db', 'zip'] }, { name: '所有文件', extensions: ['*'] }]
        : [{ name: 'MDD 音频资源', extensions: ['mdd', 'zip'] }, { name: '所有文件', extensions: ['*'] }]
    })
    if (chosen.canceled || !chosen.filePaths[0]) return undefined
    return dictionaryManager.importAsset(assetKind, chosen.filePaths[0])
  }))
  handle('dictionary:remove', (event, kind) => methodAction(event, () => {
    if (!dictionaryManager) throw new Error('词典服务尚未就绪。')
    return dictionaryManager.removeAsset(z.enum(['text', 'audio', 'examples']).parse(kind))
  }))
  handle('dictionary:open-data-dir', event => methodAction(event, async () => {
    if (!dictionaryManager) throw new Error('词典服务尚未就绪。')
    const dir = dictionaryManager.status().dataDir
    mkdirSync(dir, { recursive: true })
    const error = await shell.openPath(dir)
    if (error) throw new Error(`无法打开词库目录：${error}`)
  }))
  handle('dictionary:open-download-page', event => {
    if (!dictionaryWindow(event)) throw new Error('该接口只允许应用窗口使用。')
    return shell.openExternal(DICTIONARY_RELEASES_URL)
  })
  handle('annotation:save', (event, input) => {
    if ((event.sender !== mainWindow?.webContents && event.sender !== overlayWindow?.webContents) || event.senderFrame !== event.sender.mainFrame) throw new Error('请在应用正文中添加批注。')
    const card = saveTextAnnotation(input, store, trainerStore, activeSession?.id)
    syncStudyCards()
    return card
  })
  handle('session:save-favorite', (_event, word: string, sourceMessageId?: string) => {
    if (!activeSession) throw new Error('请先开始练习，再收藏单词。')
    const term = z.string().trim().min(1).max(500).parse(word)
    const turns = learningTurns({ source: activeSession.source, transcript: store.eventsForSession(activeSession.id).filter(event => event.status === 'complete').map(event => ({ ...event, messageId: event.id })) })
    const messageId = sourceMessageId === undefined ? undefined : z.string().min(1).max(2000).parse(sourceMessageId)
    const rawSource = messageId ? store.eventsForSession(activeSession.id).find(turn => turn.sourceMessageId === messageId || turn.id === messageId) : undefined
    if (messageId && (!rawSource || !sourceSentence(rawSource.text, term))) throw new Error('收藏词的来源句子不存在。')
    store.saveFavorite(activeSession.id, term)
    const index = rawSource ? turns.findIndex(turn => turn.messageId === rawSource.id) : turns.findIndex(turn => Boolean(sourceSentence(turn.text, term)))
    store.notebook.captureWord(activeSession.id, term, index < 0 ? undefined : index, rawSource?.id || turns[index]?.messageId, sourceSentence(rawSource?.text || turns[index]?.text || '', term))
  })
  handle('session:save-sentence', (_event, sourceMessageId: string) => {
    if (!activeSession) throw new Error('请先开始练习，再收藏句子。')
    return store.saveSentenceFavorite(activeSession.id, z.string().trim().min(1).max(2_000).parse(sourceMessageId))
  })
  const historyQuerySchema = z.object({ text: z.string().max(10_000).optional(), source: z.enum(['chatgpt-web', 'api-direct']).optional(), mode: z.enum(['text', 'voice']).optional(), level: z.enum(['A1', 'A2', 'B1', 'B2', 'C1']).optional(), status: z.enum(['completed', 'interrupted']).optional(), dateFrom: z.string().datetime().optional(), dateTo: z.string().datetime().optional() }).optional()
  handle('learning:sessions:search', (_event, query) => store.searchSessions(historyQuerySchema.parse(query)))
  handle('learning:sessions:review', async (_event, id) => {
    if (activeSession || ['starting', 'ending'].includes(practiceController.lifecycle)) throw new Error('请先结束当前练习。')
    const sessionId = z.string().uuid().parse(id)
    const { saved, warning } = await generateArchivedReview(sessionId)
    if (warning) throw new Error(warning)
    return saved
  })
  handle('learning:notebook', () => { syncStudyCards(); return store.notebook.view(store.learningArchives()) })
  handle('learning:day', (_event, input) => {
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(input)
    syncStudyCards(); return store.notebook.day(date, store.learningArchives())
  })
  handle('learning:card:create', (_event, input) => {
    const parsed = createCardSchema.parse(input)
    if (parsed.source) {
      const detail = store.getSessionDetail(parsed.source.sessionId)
      if (parsed.source.turnIndex !== undefined && !learningTurns(detail)[parsed.source.turnIndex]) throw new Error('来源句子不存在，请重新选择。')
      if (parsed.source.turnIndex !== undefined) parsed.source.messageId = learningTurns(detail)[parsed.source.turnIndex].messageId
      const original = parsed.source.messageId ? learningTurns(detail).find(turn => turn.messageId === parsed.source!.messageId) : learningTurns(detail)[parsed.source.turnIndex ?? -1]
      if (parsed.kind === 'word' && original) parsed.wordDetails = { ...parsed.wordDetails, originalSentence: sourceSentence(original.text, parsed.title) }
    }
    if (parsed.materialSource) {
      const material = trainerStore.get(parsed.materialSource.materialId)
      if (!material.sentences.some(s => s.id === parsed.materialSource!.sentenceId)) throw new Error('来源句子不存在。')
    }
    return store.notebook.create(parsed)
  })
  handle('learning:card:edit', (_event, id, input) => store.notebook.edit(z.string().uuid().parse(id), editCardSchema.parse(input)))
  handle('learning:card:review', (_event, id, rating) => store.notebook.rate(z.string().uuid().parse(id), cardRatingSchema.parse(rating)))
  handle('learning:card:defer', (_event, id) => store.notebook.defer(z.string().uuid().parse(id)))
  handle('learning:card:undo', (_event, id) => store.notebook.undo(z.string().uuid().parse(id)))
  handle('learning:preferences:save', (_event, input) => store.notebook.savePreferences(z.object({ interests: z.string().max(2000), minutes: z.union([z.literal(3), z.literal(8), z.literal(15)]) }).parse(input)))
  handle('learning:sessions:get', (_event, id) => store.getSessionDetail(z.string().uuid().parse(id)))
  handle('learning:sessions:delete', (_event, id) => store.deleteSession(z.string().uuid().parse(id)))
  handle('learning:vocabulary:list', (_event, filter) => {
    const vocabulary = store.listVocabulary(z.object({ familiarity: z.enum(['unfamiliar', 'learning', 'mastered']).optional(), dueOnly: z.boolean().optional(), text: z.string().max(500).optional() }).optional().parse(filter))
    return vocabulary.map((item) => {
      if (item.meaning) return item
      const meaning = learning.lookupLocal(item.term)?.definitions.join('；')
      return meaning ? store.saveVocabularyMeaning(item.id, meaning) : item
    })
  })
  const savedSentenceIdSchema = z.string().trim().min(1).max(4_000)
  handle('learning:sentences:list', (_event, filter) => store.listSavedSentences(z.object({ text: z.string().max(500).optional(), learningStatus: z.enum(['learning', 'mastered']).optional() }).optional().parse(filter)))
  handle('learning:sentences:update-status', (_event, id, learningStatus) => store.updateSavedSentenceStatus(savedSentenceIdSchema.parse(id), z.enum(['learning', 'mastered']).parse(learningStatus)))
  handle('learning:vocabulary:update', (_event, id, familiarity) => store.updateVocabularyFamiliarity(z.string().uuid().parse(id), z.enum(['unfamiliar', 'learning', 'mastered']).parse(familiarity)))
  handle('learning:vocabulary:review', (_event, id, rating) => store.reviewVocabulary(z.string().uuid().parse(id), z.enum(['again', 'hard', 'good', 'easy']).parse(rating)))
  handle('learning:vocabulary:queue', () => store.getReviewQueue())
  handle('learning:dashboard', (_event, period) => store.getLearningDashboard(z.enum(['week', 'month']).parse(period)))
  handle('learning:next-practice', (_event, id) => store.createNextPracticeDraft(z.string().uuid().parse(id)))
  handle('archive:get-directory', () => archiveDirectory)
  handle('archive:choose-directory', () => chooseArchiveDirectory())
  handle('community:copy-qq-group-number', () => {
    clipboard.writeText('1091142340')
    return '1091142340'
  })
  handle('data:clear', async () => { if (importingBook || activeSession || reviewQueue.busy || trainerService?.isBusy) throw new Error('请先结束当前练习或取消训练处理，再清除数据。'); const clearingAudio = trainerService.audioCache.clear(); trainerService.runtime.stop(); await clearingAudio; books.clear(); trainerStore.clear(); store.clear(); appSettings.clear(); subtitle = defaultSubtitlePreferences; events = []; practiceController.reset(); broadcast('subtitle:settings', subtitle); return setConnection(appSettings.connection('chatgpt-web', true)) })
}

protocol.registerSchemesAsPrivileged(['speakhub-media', 'speakhub-wallpaper'].map(scheme => ({ scheme, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } })))

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    activateExistingWindow(mainWindow)
  })

  void app.whenReady().then(() => {
    const workArea = screen.getPrimaryDisplay().workArea; studioBounds = { x: Math.round(workArea.x + (workArea.width - Math.min(1320, workArea.width)) / 2), y: Math.round(workArea.y + (workArea.height - Math.min(860, workArea.height)) / 2), width: Math.min(1320, workArea.width), height: Math.min(860, workArea.height) }
    const userData = app.getPath('userData'); diagnostics = new DiagnosticLog(join(userData, 'speaksub-diagnostics.jsonl')); appSettings = new AppSettingsStore(join(userData, 'app-settings.json')); updateService = new UpdateService({ currentVersion: app.getVersion(), downloadDirectory: join(userData, 'updates', 'downloads'), fetcher: (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init), openPath: (filePath) => launchInstallerAndQuit(filePath, { quit: () => app.quit() }), openExternal: (url) => shell.openExternal(url) }); try { microphoneShortcut = normalizeMicrophoneShortcut(appSettings.microphoneShortcut()) } catch { microphoneShortcut = defaultMicrophoneShortcut; appSettings.setMicrophoneShortcut(microphoneShortcut) } connection = appSettings.connection('chatgpt-web', false); subtitle = appSettings.readSubtitle()
    methodology = new MethodologyStore(join(userData, 'methodology-library.json'))
    selectorSettings = new StudySelectorSettings(join(userData,'study-selector-settings.json'),{
      encrypt:value=>{if(!safeStorage.isEncryptionAvailable())throw new Error('系统加密不可用，密钥未保存。');return safeStorage.encryptString(value)},
      decrypt:value=>safeStorage.decryptString(value)
    })
    archiveDirectory = appSettings.archiveDirectory(join(userData, 'learning-archive')); store = new SpeakSubStore(archiveDirectory); chatMarker = new ChatGPTMarkerStore(join(userData, 'last-speaksub-chat.json'))
    dictionaryManager = new DictionaryManager({ dataDir: join(userData, 'dictionary'), bundledDir: join(app.getAppPath(), 'resources', 'dictionaries', 'open-learner-dict') })
    learning = new LearningService(join(app.getAppPath(), 'resources', 'dictionaries', 'ecdict-en-zh'), askWebReview, () => appSettings.practicePreferences().promptOverrides, dictionaryManager)
    trainerStore = new TrainerStore(join(archiveDirectory, 'trainer'))
    studySelector = new StudySelector(()=>store.notebook,selectorSettings,{
      deepseek:(prompt,model,key,signal)=>requestDeepSeekSelection(prompt,model,key,signal,(input,init)=>net.fetch(input instanceof URL?input.toString():input,init)),
      chatgpt:(prompt,signal)=>{if(!connection.ready)throw new Error('请先连接 ChatGPT。');return requestChatGPTSelection(prompt,signal,WEB_PRACTICE_PARTITION)}
    })
    trainerService = new TrainerService(join(userData, 'trainer'), () => trainerStore, () => store.notebook, () => mainWindow?.webContents, () => (companion?.recordingBlocked ?? Boolean(activeSession)) || ['starting', 'ending'].includes(practiceController.lifecycle))
    trainerService.dataTransferBusy = () => transferBusy
    trainerService.materialInUse = id => activeSession?.trainerContext?.materialId === id
    trainerService.register()
    connectArchiveServices()
    wallpapers = new SubtitleWallpaperStore(join(userData, 'subtitle-wallpapers'))
    protocol.handle('speakhub-wallpaper', request => { const file = wallpapers.resolve(request.url); return file ? net.fetch(pathToFileURL(file).toString()) : new Response('Not found', { status: 404 }) })
    companion = new TrainerCompanion({
      promptOverrides: () => appSettings.practicePreferences().promptOverrides,
      material: id => trainerStore.get(id), session: () => activeSession,
      unavailable: () => transferBusy || trainerService.isBusy || ['starting', 'ending'].includes(practiceController.lifecycle),
      prepareMedia: prepareTrainerMedia,
      start: profile => startPracticeWithSubtitles(() => practiceController.start(async signal => {
        if (!connection.ready) throw new Error('请先连接 ChatGPT，再开启视频陪练。')
        activeSource = 'chatgpt-web'; activeMode = 'voice'; microphoneGate.start('voice'); microphoneGate.active = true
        chatHostView?.webContents.setAudioMuted(false); announceMicrophone()
        return prepareWebPractice(profile.topic, profile.level, profile.correctionStrength, 'voice', undefined, profile.prompt, signal, [], profile.trainerContext)
      }, () => undefined), showOverlay, reportSubtitleVisibilityError),
      pauseAudio: async () => { chatHostView?.webContents.setAudioMuted(true); await applyMicrophoneGate(false) },
      resumeAudio: async startVoice => {
        if (!chatgptAutomation || !chatHostView) throw new Error('ChatGPT 网页尚未准备好。')
        if (startVoice || !await chatgptAutomation.isVoiceActive()) {
          setConnection({ pageVisible: true })
          const result = await chatgptAutomation.waitForReplyAndStartVoice({ allowWithoutReply: true })
          if (!result.ok) throw new Error(result.message)
          setConnection({ pageVisible: false })
        }
        await applyMicrophoneGate(true)
        const input = await chatgptAutomation.ensureVoiceInputActive()
        if (!input.ok) throw new Error(input.message)
        chatHostView.webContents.setAudioMuted(false)
      },
      send: async (prompt, source) => {
        if (!chatgptAutomation || !activeSession) throw new Error('陪练已经结束。')
        // Visible in the provider chat, but not a learner utterance for review.
        setupPrompts.add(prompt.replace(/\s+/g, ' ').trim())
        pendingContext = source
        try {
          const sent = await chatgptAutomation.sendCompanionProgress(prompt)
          if (!sent.ok) throw new Error(sent.message)
          activeSession = { ...activeSession, trainerContext: source }; store.updateTrainerContext(activeSession)
        } finally { pendingContext = undefined }
      },
      changed: value => broadcast('companion:state', value)
    })
    const showPersistedOverlay = subtitle.visible
    try { registerMicrophoneShortcut(microphoneShortcut) } catch (error) { microphoneShortcutError = error instanceof Error ? error.message : 'The saved microphone shortcut is unavailable.' }
    createMainWindow(); createChatHostView(); createOverlayWindow(); installIpc(); applyWindowMode(); if (microphoneShortcutError) announceAutomation({ phase: 'failed', message: microphoneShortcutError, recoverable: true }); if (showPersistedOverlay) showOverlay()
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) { reviewShutdown = false; createMainWindow(); createChatHostView(); createOverlayWindow(); applyWindowMode() } })
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    diagnostics?.write('startup-failed', { message })
    dialog.showErrorBox(
      'inspace 启动失败',
      `程序启动时遇到错误：\n\n${message}\n\n请将此信息反馈给开发者。`,
    )
    app.quit()
  })
}

app.on('will-quit', () => globalShortcut.unregister(microphoneShortcut))

app.on('before-quit', event => {
  reviewShutdown = true
  closeChatGPTReviewWindows()
  if (trainerService?.videoLogin.isActive) { event.preventDefault(); void trainerService.videoLogin.cancel().finally(() => app.quit()) }
  studySelector?.cancelAll();trainerService?.audioCache.dispose();trainerService?.runtime.stop(); stopSessionCheckpoint(true); dictionaryManager?.close()
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
