import { AnnotatedText } from './AnnotatedText'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent } from 'react'
import { subtitleWordTokens } from '../shared/subtitle-words'
import { mergeTranscriptEvent, subtitleEvents } from '../shared/transcript'
import type { DictionaryResult, SubtitlePreferences, TranscriptEvent } from '../shared/types'
import { defaultSubtitlePreferences } from '../shared/defaults'
import { userFacingError } from '../shared/user-facing-error'
import { SubtitleAppearance } from './SubtitleAppearance'
import type { ResizeDirection } from '../main/window-layout'
import type { CompanionState } from '../shared/trainer-companion'
import { CompanionVoiceIcon } from './CompanionVoiceIcon'

const defaultSettings: SubtitlePreferences = {
  ...defaultSubtitlePreferences,
  fontSize: 24,
  opacity: 0.9,
  visible: true
}

function hexToRgba(hex: string, opacity: number): string {
  const normalized = hex.replace('#', '')
  const value = /^[\da-f]{6}$/i.test(normalized) ? normalized : '0e1713'
  const red = parseInt(value.slice(0, 2), 16)
  const green = parseInt(value.slice(2, 4), 16)
  const blue = parseInt(value.slice(4, 6), 16)
  return `rgba(${red}, ${green}, ${blue}, ${opacity})`
}

export function subtitleLineBackground(color: string, opacity: number): string {
  const rgb = color.replace('#', '').match(/.{2}/g)?.map(v => parseInt(v, 16)) ?? [255, 255, 255]
  const light = rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722 > 140
  return light ? `rgba(10,28,22,${opacity})` : `rgba(247,253,251,${opacity})`
}

type LookupState =
  | { status: 'loading'; query: string; sourceMessageId?: string; anchor: LookupAnchor; pinned: boolean; saving: boolean; saved: boolean; saveError?: string }
  | { status: 'ready'; result: DictionaryResult; sourceMessageId?: string; anchor: LookupAnchor; pinned: boolean; saving: boolean; saved: boolean; saveError?: string }
  | { status: 'error'; query: string; message: string; sourceMessageId?: string; anchor: LookupAnchor; pinned: boolean; saving: boolean; saved: boolean; saveError?: string }

interface LookupAnchor {
  left: number
  top: number
  placement: 'above' | 'below'
  maxHeight: number
}

type SentenceSaveState = { status: 'saving' | 'saved' | 'error'; message?: string }

const subtitleTextGutter = 57
export const subtitleCharactersPerLine = (width: number, fontSize: number): number => Math.max(10, Math.floor((width - subtitleTextGutter * 2) / fontSize))

// AI responses may contain paragraph breaks intended for chat, not for the compact overlay.
function subtitleDisplayText(text: string): string {
  return text.replace(/[\t ]*\r?\n+[\t ]*/g, ' ')
}

export function SubtitleOverlay() {
  const [settings, setSettings] = useState<SubtitlePreferences>(defaultSettings)
  const [events, setEvents] = useState<TranscriptEvent[]>([])
  const [practiceActive, setPracticeActive] = useState(false)
  const [textPracticeActive, setTextPracticeActive] = useState(false)
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string>()
  const [endingPractice, setEndingPractice] = useState(false)
  const [companion, setCompanion] = useState<CompanionState>()
  const [switchingVoice, setSwitchingVoice] = useState(false), [voiceError, setVoiceError] = useState<string>()
  const voiceRequest = useRef(0)
  const [followingLatest, setFollowingLatest] = useState(true)
  const followLatest = useRef(true)
  const sessionId = useRef<string | undefined>(undefined)
  const [hoveredToolbar, setHoveredToolbar] = useState(false)
  const [appearanceOpen, setAppearanceOpen] = useState(false), [wallpaperFailed, setWallpaperFailed] = useState(false)
  const [lookupState, setLookupState] = useState<LookupState>()
  const [sentenceSaveStates, setSentenceSaveStates] = useState<Record<string, SentenceSaveState>>({})
  const lookupRequest = useRef(0)
  const sendRequest = useRef(0)
  const overlayInteractive = useRef<boolean | undefined>(undefined)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const resizeStart = useRef<{ direction: ResizeDirection; origin: NonNullable<SubtitlePreferences['bounds']>; pointerId: number; screenX: number; screenY: number } | undefined>(undefined)
  const dragStart = useRef<{ origin: NonNullable<SubtitlePreferences['bounds']>; pointerId: number; screenX: number; screenY: number } | undefined>(undefined)
  const setOverlayInteractivity = (interactive: boolean) => {
    if (overlayInteractive.current === interactive) return
    overlayInteractive.current = interactive
    void window.speaksub.setOverlayInteractive(interactive)
  }
  const syncOverlayInteractivity = (target: EventTarget | null) => {
    const interactive = target instanceof Element && Boolean(target.closest(settings.locked ? '[data-subtitle-lock-access]' : '[data-subtitle-interactive]'))
    setOverlayInteractivity(interactive)
  }

  useEffect(() => {
    let disposed = false
    let request = 0
    let reading = false
    let visible = false
    let settingsVersion = 0
    let pending: TranscriptEvent[] = []
    const refreshPracticeState = () => {
      const currentRequest = ++request
      const currentSettingsVersion = settingsVersion
      reading = true
      pending = []
      void window.speaksub.getState().then((state) => {
        if (disposed || currentRequest !== request) return
        // A snapshot can arrive after newer IPC chunks. Replay those chunks so
        // reopening/refreshing the overlay cannot erase or roll back subtitles.
        const updates = pending.filter(event => event.sessionId === state.session?.id)
        if (sessionId.current !== state.session?.id) { sessionId.current = state.session?.id; followLatest.current = true; setFollowingLatest(true) }
        if (currentSettingsVersion === settingsVersion) { setSettings(state.settings); visible = state.settings.visible }
        setEvents(updates.reduce(mergeTranscriptEvent, state.events))
        setPracticeActive(Boolean(state.session))
        setTextPracticeActive(Boolean(state.session) && state.mode === 'text')
      }).catch(() => { /* Keep live subtitles when a snapshot is unavailable. */ })
        .finally(() => { if (currentRequest === request) { reading = false; pending = [] } })
    }
    const removeEvents = window.speaksub.onTranscript((event) => {
      if (reading) pending = mergeTranscriptEvent(pending, event)
      setEvents(current => mergeTranscriptEvent(current, event))
    })
    const removeSettings = window.speaksub.onSubtitleSettings((next) => {
      ++settingsVersion
      setSettings(next)
      if (next.visible && !visible) refreshPracticeState()
      visible = next.visible
    })
    const removeAutomation = window.speaksub.onAutomationStatus(refreshPracticeState)
    const removePracticeEnded = window.speaksub.onPracticeEnded(() => { ++request; ++voiceRequest.current; reading = false; pending = []; setPracticeActive(false); setTextPracticeActive(false); setSentenceSaveStates({}); setEndingPractice(false); setCompanion(undefined); setSwitchingVoice(false); setVoiceError(undefined) })
    refreshPracticeState()
    return () => { disposed = true; removeEvents(); removeSettings(); removeAutomation(); removePracticeEnded() }
  }, [])
  useEffect(() => {
    const api = window.speaksub.companion
    if (!api) return
    let disposed = false, revision = 0
    const remove = api.onState(next => { ++revision; setCompanion(next); if (!next) { ++voiceRequest.current; setSwitchingVoice(false); setVoiceError(undefined) } })
    const initial = revision
    void api.state().then(next => { if (!disposed && revision === initial) setCompanion(next) }).catch(() => undefined)
    return () => { disposed = true; ++voiceRequest.current; remove() }
  }, [])
  const toggleCompanion = async () => {
    const api = window.speaksub.companion
    if (!api || !companion || companion.busy || switchingVoice || endingPractice) return
    const request = ++voiceRequest.current
    setSwitchingVoice(true); setVoiceError(undefined)
    try { const next = companion.paused ? await api.resume() : await api.pause(); if (request === voiceRequest.current) setCompanion(next) }
    catch (error) { if (request === voiceRequest.current) setVoiceError(userFacingError(error)) }
    finally { if (request === voiceRequest.current) setSwitchingVoice(false) }
  }

  // Match the real grid width: shell padding plus equal label-sized gutters on
  // both sides of the subtitle text. This estimate only controls event retention;
  // the browser remains responsible for the actual word wrapping.
  const charactersPerLine = subtitleCharactersPerLine(settings.bounds?.width ?? window.innerWidth, settings.fontSize)
  const displayed = useMemo(() => subtitleEvents(events, settings.mode, settings.historyMode === 'compact' ? settings.maxLines : Infinity, charactersPerLine), [events, settings.mode, settings.maxLines, settings.historyMode, charactersPerLine])
  useLayoutEffect(() => {
    const transcript = transcriptRef.current
    if (transcript && followLatest.current) transcript.scrollTop = transcript.scrollHeight
  }, [displayed, settings.fontSize, textPracticeActive, companion?.paused])
  useEffect(() => {
    const resized = () => {
      const transcript = transcriptRef.current
      if (transcript && followLatest.current) transcript.scrollTop = transcript.scrollHeight
    }
    window.addEventListener('resize', resized)
    return () => window.removeEventListener('resize', resized)
  }, [])
  const trackScroll = () => {
    const transcript = transcriptRef.current
    if (!transcript) return
    const nearBottom = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 32
    followLatest.current = nearBottom; setFollowingLatest(nearBottom)
  }
  const jumpToLatest = () => {
    followLatest.current = true; setFollowingLatest(true)
    const transcript = transcriptRef.current
    if (transcript) transcript.scrollTop = transcript.scrollHeight
  }
  useEffect(jumpToLatest, [settings.mode, settings.historyMode])
  useEffect(() => {
    overlayInteractive.current = undefined
    syncOverlayInteractivity(null)
  }, [settings.locked])
  const toolbarOpen = hoveredToolbar || appearanceOpen
  const shellClass = ['subtitle-shell', settings.wallpaper && !wallpaperFailed ? 'has-wallpaper' : '', settings.locked ? 'locked' : '', toolbarOpen ? 'toolbar-open' : '', 'layout-same-side', `background-${settings.background}`].filter(Boolean).join(' ')
  useEffect(() => setWallpaperFailed(false), [settings.wallpaper?.id])
  const style = {
    fontSize: settings.fontSize,
    background: settings.wallpaper && !wallpaperFailed ? 'transparent' : settings.background === 'transparent' ? 'transparent' : hexToRgba(settings.backgroundColor, settings.backgroundOpacity * settings.opacity),
    '--line-opacity': settings.lineOpacity ?? .72,
    '--assistant-background': subtitleLineBackground(settings.assistantColor, settings.lineOpacity ?? .72),
    '--user-background': subtitleLineBackground(settings.userColor, settings.lineOpacity ?? .72),
    '--assistant-color': settings.assistantColor,
    '--user-color': settings.userColor
  } as CSSProperties
  const update = (input: Partial<SubtitlePreferences>) => void window.speaksub.updateSubtitle(input).catch(() => undefined)
  const beginResize = (direction: ResizeDirection, event: PointerEvent<HTMLDivElement>) => {
    if (settings.locked || !settings.bounds || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    resizeStart.current = { direction, origin: settings.bounds, pointerId: event.pointerId, screenX: event.screenX, screenY: event.screenY }
  }
  const resize = (event: PointerEvent<HTMLDivElement>) => {
    const start = resizeStart.current
    if (!start || start.pointerId !== event.pointerId) return
    void window.speaksub.resizeOverlay(start.direction, start.origin, event.screenX - start.screenX, event.screenY - start.screenY)
  }
  const finishResize = (event: PointerEvent<HTMLDivElement>) => {
    if (resizeStart.current?.pointerId !== event.pointerId) return
    resizeStart.current = undefined
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const beginDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (settings.locked || !settings.bounds || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragStart.current = { origin: settings.bounds, pointerId: event.pointerId, screenX: event.screenX, screenY: event.screenY }
    setOverlayInteractivity(true)
  }
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragStart.current
    if (!start || start.pointerId !== event.pointerId) return
    void window.speaksub.moveOverlay(start.origin, event.screenX - start.screenX, event.screenY - start.screenY)
  }
  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (dragStart.current?.pointerId !== event.pointerId) return
    dragStart.current = undefined
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const handleMouseMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    syncOverlayInteractivity(event.target)
  }

  const lookupWord = async (word: string, context: string, target: HTMLElement, pinned = false, sourceMessageId?: string) => {
    if (!pinned && lookupState?.pinned) return
    const request = lookupRequest.current + 1
    lookupRequest.current = request
    const shell = target.closest<HTMLElement>('.subtitle-shell')
    if (!shell) return
    const targetBounds = target.getBoundingClientRect()
    const shellBounds = shell.getBoundingClientRect()
    const horizontalPadding = 18
    const verticalPadding = 12
    const gap = 8
    const popoverWidth = Math.min(360, shellBounds.width - horizontalPadding * 2)
    const targetTop = targetBounds.top - shellBounds.top
    const targetBottom = targetBounds.bottom - shellBounds.top
    const availableAbove = targetTop - verticalPadding - gap
    const availableBelow = shellBounds.height - targetBottom - verticalPadding - gap
    const placement: LookupAnchor['placement'] = availableAbove >= availableBelow ? 'above' : 'below'
    const availableHeight = placement === 'above' ? availableAbove : availableBelow
    const center = targetBounds.left - shellBounds.left + targetBounds.width / 2
    const anchor = {
      left: Math.min(Math.max(center, horizontalPadding + popoverWidth / 2), shellBounds.width - horizontalPadding - popoverWidth / 2),
      top: placement === 'above' ? targetTop - gap : targetBottom + gap,
      placement,
      maxHeight: Math.max(0, availableHeight)
    }
    setLookupState({ status: 'loading', query: word, sourceMessageId, anchor, pinned, saving: false, saved: false })
    try {
      const result = await window.speaksub.lookup(word, context)
      if (lookupRequest.current === request) setLookupState({ status: 'ready', result, sourceMessageId, anchor, pinned, saving: false, saved: false })
    } catch (error) {
      const message = userFacingError(error, '查词失败，请稍后重试。')
      if (lookupRequest.current === request) setLookupState({ status: 'error', query: word, message, sourceMessageId, anchor, pinned, saving: false, saved: false })
    }
  }
  const dismissLookup = () => {
    setLookupState((current) => {
      if (current?.pinned) return current
      lookupRequest.current += 1
      return undefined
    })
  }
  const closePinnedLookup = () => {
    setLookupState((current) => {
      if (!current?.pinned) return current
      lookupRequest.current += 1
      return undefined
    })
  }
  useEffect(() => {
    const dismissOnBlur = () => closePinnedLookup()
    window.addEventListener('blur', dismissOnBlur)
    return () => window.removeEventListener('blur', dismissOnBlur)
  }, [])
  const saveLookup = async () => {
    const current = lookupState
    if (!current || current.saving || current.saved) return
    setLookupState({ ...current, saving: true, saveError: undefined })
    try {
      await window.speaksub.saveSessionFavorite(current.status === 'ready' ? current.result.query : current.query, current.sourceMessageId)
      setLookupState((next) => next ? { ...next, saving: false, saved: true } : next)
    } catch (error) {
      const saveError = userFacingError(error, '单词收藏失败，请重试。')
      setLookupState((next) => next ? { ...next, saving: false, saveError } : next)
    }
  }
  const saveSentence = async (event: TranscriptEvent) => {
    const current = sentenceSaveStates[event.sourceMessageId]
    if (current?.status === 'saving' || current?.status === 'saved') return
    setSentenceSaveStates((states) => ({ ...states, [event.sourceMessageId]: { status: 'saving' } }))
    try {
      await window.speaksub.saveSessionSentence(event.sourceMessageId)
      setSentenceSaveStates((states) => ({ ...states, [event.sourceMessageId]: { status: 'saved' } }))
    } catch (error) {
      setSentenceSaveStates((states) => ({ ...states, [event.sourceMessageId]: { status: 'error', message: userFacingError(error, '句子收藏失败，请重试。') } }))
    }
  }
  const sendTextMessage = async () => {
    const outgoing = message.trim()
    if (!outgoing) return
    const request = ++sendRequest.current
    setMessage('')
    setSendError(undefined)
    setSending(true)
    try {
      await window.speaksub.sendPracticeMessage(outgoing)
    } catch (error) {
      if (request === sendRequest.current) {
        setMessage((current) => current || outgoing)
        setSendError(userFacingError(error, '消息发送失败，请重试。'))
      }
    } finally {
      if (request === sendRequest.current) setSending(false)
    }
  }
  const endPractice = async () => {
    if (!practiceActive || endingPractice) return
    setEndingPractice(true)
    try { await window.speaksub.endPractice() }
    catch { setEndingPractice(false) }
  }

  return <div className={shellClass} style={style} onMouseMove={handleMouseMove} onMouseLeave={() => { if (!dragStart.current) syncOverlayInteractivity(null) }} onPointerDown={closePinnedLookup}>
    {companion && <div className={`subtitle-companion-state${companion.paused ? ' is-paused' : ''}`} data-subtitle-interactive data-subtitle-lock-access><div className="subtitle-companion-caption"><span className="subtitle-companion-symbol"><CompanionVoiceIcon/></span><div><span role="status" title={companion.paused ? '播放原声或跟读时暂停，点击继续聊天可接回同一场对话。' : '暂停聊天后可以播放原声或跟读。'}>{switchingVoice || companion.busy ? '正在切换…' : companion.paused ? companion.voiceReady ? '聊天已暂停' : '语音尚未开启' : '语音聊天中'}</span>{companion.paused && <small>接回刚才的话题</small>}</div></div><button type="button" data-subtitle-interactive data-subtitle-lock-access disabled={switchingVoice || companion.busy || endingPractice} onClick={() => void toggleCompanion()}><span>{switchingVoice || companion.busy ? '请稍候…' : companion.paused ? companion.voiceReady ? '继续语音聊天' : '重试语音' : '暂停聊天'}</span>{companion.paused && <CompanionVoiceIcon kind="arrow"/>}</button></div>}
    {voiceError && <div className="subtitle-companion-error" data-subtitle-interactive data-subtitle-lock-access role="alert">{voiceError}<button type="button" onClick={() => void window.speaksub.showConnectionPage().catch(e => setVoiceError(userFacingError(e)))}>打开网页</button></div>}
    {settings.wallpaper && !wallpaperFailed && <div className="subtitle-wallpaper-layer" aria-hidden="true" style={{ opacity: settings.wallpaper.opacity * settings.opacity }}><img src={`speakhub-wallpaper://local/${settings.wallpaper.id}`} alt="" style={{ objectPosition: `50% ${settings.wallpaper.position}%`, filter: `blur(${settings.wallpaper.blur}px)` }} onError={() => setWallpaperFailed(true)}/><div style={{ background: `rgba(0,0,0,${settings.wallpaper.shade})` }}/></div>}
    {appearanceOpen && !settings.locked && <section className="subtitle-appearance-popover" data-subtitle-interactive onPointerDown={e => e.stopPropagation()}><header><strong>字幕外观</strong><button type="button" aria-label="关闭外观设置" onClick={() => setAppearanceOpen(false)}>完成</button></header><SubtitleAppearance settings={settings}/></section>}
    {!settings.locked && <div className="subtitle-size-hint" aria-hidden="true">⌟</div>}
    {!settings.locked && (['top', 'right', 'bottom', 'left', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as ResizeDirection[]).map((direction) => <div key={direction} data-subtitle-interactive className={`subtitle-resize-handle ${direction}`} onPointerDown={(event) => beginResize(direction, event)} onPointerMove={resize} onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize}/>) }
    <div className="subtitle-toolbar-zone" data-subtitle-interactive data-subtitle-lock-access onMouseEnter={() => { setHoveredToolbar(true); setOverlayInteractivity(true) }} onMouseLeave={() => setHoveredToolbar(false)}>
      {settings.locked ? <><div className="subtitle-lock-handle" title="解锁字幕"><div className="subtitle-drag-bars"><span></span><span></span><span></span></div></div>{toolbarOpen && <button className="subtitle-unlock" data-subtitle-interactive type="button" title="解锁字幕" onClick={() => update({ locked: false })}>解锁</button>}</> : <><div className="subtitle-drag-zone" title="拖动字幕" onPointerDown={beginDrag} onPointerMove={drag} onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}><div className="subtitle-drag-bars"><span></span><span></span><span></span></div></div>
          <div className="subtitle-controls" onClick={(event) => event.stopPropagation()}>
            <div className="subtitle-settings-row"><label>字号<input aria-label="字幕字号" type="range" min="12" max="64" value={settings.fontSize} onChange={(event) => update({ fontSize: Number(event.target.value) })}/></label><label>陪练 <input aria-label="陪练字幕颜色" type="color" value={settings.assistantColor} onChange={(event) => update({ assistantColor: event.target.value })}/></label><label>我 <input aria-label="我的字幕颜色" type="color" value={settings.userColor} onChange={(event) => update({ userColor: event.target.value })}/></label><button className="subtitle-lock" type="button" title="锁定字幕" onClick={() => update({ locked: true })}>锁定</button></div>
            <button className="subtitle-appearance-toggle" type="button" onClick={() => setAppearanceOpen(value => !value)}>外观</button><div className="subtitle-action-row">{practiceActive ? <button className="subtitle-end-practice" type="button" disabled={endingPractice} onClick={() => void endPractice()}>{endingPractice ? '结束中…' : '结束对话'}</button> : <span/>}<button className="subtitle-close" type="button" title="关闭字幕" onClick={() => void window.speaksub.toggleOverlay()}>关闭字幕</button></div>
          </div></>}
    </div>
    <div className="subtitle-transcript" data-subtitle-interactive ref={transcriptRef} onScroll={trackScroll}>
      {displayed.length
        ? displayed.map((event) => <p className={`subtitle-line ${event.speaker}${event.interrupted ? ' interrupted' : ''}`} key={event.id}><b>{event.speaker === 'assistant' ? `陪练${event.interrupted ? ' · 已打断' : ''}` : '我'}</b><span className="subtitle-text"><AnnotatedText text={event.text} source={{ type: 'session', sessionId: event.sessionId, messageId: event.sourceMessageId }} disabled={settings.locked || !practiceActive || event.status !== 'complete'} onStart={() => { closePinnedLookup(); followLatest.current = false; setFollowingLatest(false) }}>{subtitleWordTokens(subtitleDisplayText(event.text)).map((token, index) => token.clickable
          ? <button className="subtitle-word" data-subtitle-interactive key={index} onMouseEnter={(mouse) => void lookupWord(token.text, event.text, mouse.currentTarget, false, event.sourceMessageId)} onMouseLeave={dismissLookup} onFocus={(focus) => void lookupWord(token.text, event.text, focus.currentTarget, false, event.sourceMessageId)} onBlur={dismissLookup} onClick={(click) => { click.stopPropagation(); void lookupWord(token.text, event.text, click.currentTarget, true, event.sourceMessageId) }}>{token.text}</button>
          : <span className="subtitle-fragment" key={index}>{token.text}</span>)}</AnnotatedText>{event.status === 'complete' && practiceActive && (() => {
            const saveState = sentenceSaveStates[event.sourceMessageId]
            const saved = saveState?.status === 'saved'
            const saving = saveState?.status === 'saving'
            return <button className={`subtitle-sentence-save${saved ? ' saved' : ''}${saveState?.status === 'error' ? ' error' : ''}`} data-subtitle-interactive type="button" aria-label={saved ? '句子已收藏' : '收藏句子'} title={saveState?.message ?? (saved ? '句子已收藏' : '收藏句子')} disabled={saved || saving} onPointerDown={(pointer) => pointer.stopPropagation()} onClick={(click) => { click.stopPropagation(); void saveSentence(event) }}><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4 2.5h8v11l-4-2.4-4 2.4z"/></svg><span>{saved ? '已收藏' : saving ? '收藏中…' : saveState?.status === 'error' ? '重试收藏' : '收藏句子'}</span></button>
          })()}</span></p>)
        : <p className="subtitle-empty">开始练习后，这里会显示对话字幕。</p>}
    </div>
    {!followingLatest && <button className="subtitle-jump-latest" data-subtitle-interactive type="button" onClick={jumpToLatest}>回到最新 ↓</button>}
    {textPracticeActive && <form className="subtitle-composer" data-subtitle-interactive aria-busy={sending} onSubmit={(event) => { event.preventDefault(); void sendTextMessage() }}>
      <input aria-label="输入文字消息" value={message} onChange={(event) => setMessage(event.target.value)} placeholder="输入文字，按 Enter 发送" autoComplete="off" />
      <button type="submit" aria-label={sending ? '打断当前回复并发送' : '发送'} disabled={!message.trim()}>发送</button>
      {sendError && <p role="alert">{sendError}</p>}
    </form>}
    {lookupState && <aside className={`lookup-popover ${lookupState.anchor.placement} ${lookupState.pinned ? 'pinned' : ''}`} data-subtitle-interactive style={{ left: lookupState.anchor.left, top: lookupState.anchor.top, maxHeight: lookupState.anchor.maxHeight }} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      {lookupState.status === 'loading' && <><div className="lookup-heading"><strong>{lookupState.query}</strong></div><p>正在查词…</p></>}
      {lookupState.status === 'error' && <><div className="lookup-heading"><strong>{lookupState.query}</strong></div><p>{lookupState.message}</p></>}
      {lookupState.status === 'ready' && <><div className="lookup-heading"><strong>{lookupState.result.query}</strong>{lookupState.result.phonetic && <small>/{lookupState.result.phonetic}/</small>}</div><p>{lookupState.result.definitions.join('; ') || lookupState.result.contextualMeaning || '暂无释义。'}</p>{lookupState.result.naturalAlternative && <p>更自然的说法：{lookupState.result.naturalAlternative}</p>}</>}
      {lookupState.pinned && <div className="lookup-actions"><button type="button" title="收藏单词" aria-label="收藏单词" disabled={lookupState.saving || lookupState.saved} onClick={() => void saveLookup()}>{lookupState.saved ? '已收藏' : lookupState.saving ? '收藏中…' : '收藏'}</button>{lookupState.saveError && <small role="alert">{lookupState.saveError}</small>}</div>}
    </aside>}
  </div>
}
