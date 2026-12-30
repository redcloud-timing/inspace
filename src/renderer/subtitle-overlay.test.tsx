// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeakSubApi, SubtitlePreferences } from '../shared/types'
import { SubtitleOverlay, subtitleCharactersPerLine, subtitleLineBackground } from './subtitle-overlay'
import type { CompanionState } from '../shared/trainer-companion'

const initialSettings: SubtitlePreferences = {
  mode: 'assistant', background: 'glass', backgroundColor: '#0e1713', backgroundOpacity: 0.86,
  assistantColor: '#f1f6f3', userColor: '#fff1c9', fontSize: 24, opacity: 0.9, locked: false, visible: true, maxLines: 4
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let settings = initialSettings
let settingsListener: ((next: SubtitlePreferences) => void) | undefined
let transcriptListener: ((event: Parameters<SpeakSubApi['onTranscript']>[0] extends (event: infer Event) => void ? Event : never) => void) | undefined
let updateSubtitle: ReturnType<typeof vi.fn>
let setOverlayInteractive: ReturnType<typeof vi.fn>
let moveOverlay: ReturnType<typeof vi.fn>
let lookup: ReturnType<typeof vi.fn>
let practiceActive = false
let practiceMode: 'text' | 'voice' = 'text'
let endPractice: ReturnType<typeof vi.fn>
let sendPracticeMessage: ReturnType<typeof vi.fn>
let saveSessionSentence: ReturnType<typeof vi.fn>
let practiceEndedListener: ((result: Parameters<SpeakSubApi['onPracticeEnded']>[0] extends (result: infer Result) => void ? Result : never) => void) | undefined
let automationListener: Parameters<SpeakSubApi['onAutomationStatus']>[0] | undefined

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  settings = { ...initialSettings }
  practiceActive = false
  practiceMode = 'text'
  endPractice = vi.fn(async () => undefined)
  sendPracticeMessage = vi.fn(async () => undefined)
  saveSessionSentence = vi.fn(async (sourceMessageId: string) => ({ sourceMessageId, speaker: 'assistant' as const, text: 'hello world', savedAt: 'now' }))
  setOverlayInteractive = vi.fn(async () => undefined)
  moveOverlay = vi.fn(async () => settings)
  lookup = vi.fn(async (query: string) => ({ query, definitions: ['definition'] }))
  updateSubtitle = vi.fn(async (input: Partial<SubtitlePreferences>) => {
    settings = { ...settings, ...input }
    settingsListener?.(settings)
    return settings
  })
  const api = {
    getState: vi.fn(async () => ({ session: practiceActive ? { id: 'session-1', startedAt: 'now', correctionStrength: 'normal' } : undefined, settings, events: [], connection: {}, automation: {}, source: 'chatgpt-web', mode: practiceMode, lifecycle: practiceActive ? 'active' : 'idle' })),
    updateSubtitle,
    setOverlayInteractive,
    moveOverlay,
    lookup,
    endPractice,
    sendPracticeMessage,
    saveSessionSentence,
    onTranscript: vi.fn((listener) => { transcriptListener = listener; return () => { transcriptListener = undefined } }),
    onSubtitleSettings: vi.fn((listener) => { settingsListener = listener; return () => { settingsListener = undefined } }),
    onAutomationStatus: vi.fn((listener) => { automationListener = listener; return () => { automationListener = undefined } }),
    onPracticeEnded: vi.fn((listener) => { practiceEndedListener = listener; return () => { practiceEndedListener = undefined } }),
    onVoiceAudio: vi.fn(() => () => undefined),
    onVoiceInterrupt: vi.fn(() => () => undefined),
    notifyVoicePlaybackEnded: vi.fn(async () => undefined)
  } as unknown as SpeakSubApi
  window.speaksub = api
  window.speaksub.saveTextAnnotation = vi.fn(async () => ({ id: 'annotation' })) as any
})

afterEach(() => { act(() => root.unmount()); container.remove() })

const renderOverlay = async () => {
  await act(async () => { root.render(<SubtitleOverlay/>); await Promise.resolve(); await Promise.resolve() })
}

const pointerEvent = (type: string, input: { pointerId: number; screenX: number; screenY: number; buttons?: number }) => {
  const event = new MouseEvent(type, { bubbles: true, button: 0, buttons: input.buttons ?? 1, screenX: input.screenX, screenY: input.screenY })
  Object.defineProperty(event, 'pointerId', { value: input.pointerId })
  return event
}

describe('SubtitleOverlay lock controls', () => {
  it('ignores out-of-order snapshots and preserves streaming updates for an existing message', async () => {
    practiceActive = true
    await renderOverlay()
    const initial = await window.speaksub.getState()
    const finishes: Array<(value: typeof initial) => void> = []
    vi.mocked(window.speaksub.getState).mockImplementation(() => new Promise(resolve => finishes.push(resolve)))
    await act(async () => { automationListener?.({ phase: 'idle', message: '' }); automationListener?.({ phase: 'idle', message: '' }) })
    const event = { id: 'live', sessionId: 'session-1', sourceMessageId: 'live', speaker: 'assistant' as const, text: 'The full streaming answer', status: 'streaming' as const, receivedAt: 'now' }
    await act(async () => { transcriptListener?.(event) })
    await act(async () => { finishes[1]({ ...initial, events: [{ ...event, text: 'The full' }] }) })
    await act(async () => { finishes[0]({ ...initial, events: [] }) })
    expect(container.querySelectorAll('.subtitle-line')).toHaveLength(1)
    expect(container.textContent).toContain('The full streaming answer')
  })

  it('resynchronizes missed messages when the overlay is shown again', async () => {
    practiceActive = true
    await renderOverlay()
    const snapshot = await window.speaksub.getState()
    await act(async () => { settingsListener?.({ ...settings, visible: false }) })
    vi.mocked(window.speaksub.getState).mockResolvedValue({ ...snapshot, events: [{ id: 'missed', sessionId: 'session-1', sourceMessageId: 'missed', speaker: 'assistant', text: 'Recovered after reopening', status: 'complete', receivedAt: 'now' }] })
    await act(async () => { settingsListener?.({ ...settings, visible: true }) })
    expect(container.textContent).toContain('Recovered after reopening')
  })

  it('preserves live subtitles received while an older initial snapshot is loading', async () => {
    let finish!: (value: Awaited<ReturnType<SpeakSubApi['getState']>>) => void
    const snapshot = await window.speaksub.getState()
    vi.mocked(window.speaksub.getState).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await renderOverlay()
    const event = { id: 'live', sessionId: 'session-1', sourceMessageId: 'live', speaker: 'assistant' as const, text: 'This is the newest subtitle.', status: 'complete' as const, receivedAt: 'now' }
    await act(async () => { transcriptListener?.(event) })
    expect(container.textContent).toContain('This is the newest subtitle.')
    await act(async () => { finish({ ...snapshot, session: { id: 'session-1' } as NonNullable<typeof snapshot.session> }); await Promise.resolve() })
    expect(container.textContent).toContain('This is the newest subtitle.')
  })

  it('keeps the three-bar unlock handle while hiding regular controls', async () => {
    await renderOverlay()
    const lock = container.querySelector<HTMLButtonElement>('.subtitle-lock')!
    expect(lock.textContent).toBe('锁定')

    await act(async () => { lock.click(); await Promise.resolve() })

    expect(updateSubtitle).toHaveBeenCalledWith({ locked: true })
    expect(container.querySelector('.subtitle-drag-zone')).toBeNull()
    expect(container.querySelector('.subtitle-controls')).toBeNull()
    expect(container.querySelector('.subtitle-close')).toBeNull()
    expect(container.querySelector('.subtitle-lock-handle')).not.toBeNull()
    expect(container.querySelector('.subtitle-unlock')).toBeNull()

    const toolbar = container.querySelector<HTMLDivElement>('.subtitle-toolbar-zone')!
    await act(async () => { toolbar.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); await Promise.resolve() })
    expect(container.querySelector('.toolbar-open')).not.toBeNull()
    const unlock = container.querySelector<HTMLButtonElement>('.subtitle-unlock')!
    expect(unlock.textContent).toBe('解锁')
    await act(async () => { unlock.click(); await Promise.resolve() })
    expect(updateSubtitle).toHaveBeenLastCalledWith({ locked: false })
  })

  it('places the active-session ending action to the left of the horizontal close action', async () => {
    practiceActive = true
    await renderOverlay()

    const actionRow = container.querySelector('.subtitle-action-row')!
    const endButton = actionRow.querySelector<HTMLButtonElement>('.subtitle-end-practice')!
    const closeButton = actionRow.querySelector<HTMLButtonElement>('.subtitle-close')!
    expect(endButton.textContent).toBe('结束对话')
    expect(closeButton.textContent).toBe('关闭字幕')
    expect(Array.from(actionRow.children)).toEqual([endButton, closeButton])

    await act(async () => { endButton.click(); await Promise.resolve() })
    expect(endPractice).toHaveBeenCalledOnce()
    expect(endButton.disabled).toBe(true)

    await act(async () => { practiceEndedListener?.({} as Parameters<NonNullable<typeof practiceEndedListener>>[0]); await Promise.resolve() })
    expect(container.querySelector('.subtitle-end-practice')).toBeNull()
    expect(container.querySelector<HTMLButtonElement>('.subtitle-close')?.textContent).toBe('关闭字幕')
  })
})

describe('SubtitleOverlay mouse passthrough', () => {
  it('only captures the mouse over interactive subtitle elements and keeps the lock handle interactive', async () => {
    await renderOverlay()
    expect(setOverlayInteractive).toHaveBeenLastCalledWith(false)
    setOverlayInteractive.mockClear()

    const event = { id: 'event-1', sessionId: 'session-1', sourceMessageId: 'message-1', speaker: 'assistant' as const, text: 'hello world', status: 'complete' as const, receivedAt: 'now' }
    await act(async () => { transcriptListener?.(event); await Promise.resolve() })

    const shell = container.querySelector<HTMLDivElement>('.subtitle-shell')!
    const word = container.querySelector<HTMLButtonElement>('.subtitle-word')!
    const toolbar = container.querySelector<HTMLDivElement>('.subtitle-toolbar-zone')!
    await act(async () => { word.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); await Promise.resolve() })
    expect(setOverlayInteractive).toHaveBeenLastCalledWith(true)

    await act(async () => { shell.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); await Promise.resolve() })
    expect(setOverlayInteractive).toHaveBeenLastCalledWith(false)

    await act(async () => { toolbar.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); await Promise.resolve() })
    expect(setOverlayInteractive).toHaveBeenLastCalledWith(true)

    await act(async () => { settingsListener?.({ ...settings, locked: true }); await Promise.resolve() })
    expect(setOverlayInteractive).toHaveBeenLastCalledWith(false)
    setOverlayInteractive.mockClear()

    await act(async () => { word.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); await Promise.resolve() })
    expect(setOverlayInteractive).not.toHaveBeenCalledWith(true)

    const lockHandle = container.querySelector<HTMLDivElement>('.subtitle-lock-handle')!
    await act(async () => { lockHandle.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); await Promise.resolve() })
    expect(setOverlayInteractive).toHaveBeenLastCalledWith(true)
  })

  it('dismisses a pinned word lookup after focus moves to another app', async () => {
    await renderOverlay()
    const event = { id: 'event-2', sessionId: 'session-1', sourceMessageId: 'message-2', speaker: 'assistant' as const, text: 'hello world', status: 'complete' as const, receivedAt: 'now' }
    await act(async () => { transcriptListener?.(event); await Promise.resolve() })

    const word = container.querySelector<HTMLButtonElement>('.subtitle-word')!
    await act(async () => { word.click(); await Promise.resolve(); await Promise.resolve() })
    expect(container.querySelector('.lookup-popover.pinned')).not.toBeNull()
    const popover = container.querySelector<HTMLDivElement>('.lookup-popover.pinned')!
    setOverlayInteractive.mockClear()
    await act(async () => { popover.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); await Promise.resolve() })
    expect(setOverlayInteractive).toHaveBeenLastCalledWith(true)

    const shell = container.querySelector<HTMLDivElement>('.subtitle-shell')!
    await act(async () => { shell.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); await Promise.resolve() })
    expect(container.querySelector('.lookup-popover.pinned')).not.toBeNull()

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await Promise.resolve() })
    expect(container.querySelector('.lookup-popover')).toBeNull()
    await act(async () => { word.click(); await Promise.resolve(); await Promise.resolve() })
    expect(container.querySelector('.lookup-popover.pinned')).not.toBeNull()
    await act(async () => { window.dispatchEvent(new Event('blur')); await Promise.resolve() })
    expect(container.querySelector('.lookup-popover')).toBeNull()
  })

  it('keeps moving the unlocked overlay after the pointer leaves the narrow drag handle', async () => {
    settings = { ...initialSettings, bounds: { x: 100, y: 200, width: 600, height: 240 } }
    await renderOverlay()
    const dragHandle = container.querySelector<HTMLDivElement>('.subtitle-drag-zone')!
    const setPointerCapture = vi.fn()
    const releasePointerCapture = vi.fn()
    dragHandle.setPointerCapture = setPointerCapture
    dragHandle.hasPointerCapture = vi.fn(() => true)
    dragHandle.releasePointerCapture = releasePointerCapture
    await act(async () => {
      dragHandle.dispatchEvent(pointerEvent('pointerdown', { pointerId: 7, screenX: 300, screenY: 400 }))
      dragHandle.dispatchEvent(pointerEvent('pointermove', { pointerId: 7, screenX: 900, screenY: 50 }))
      dragHandle.dispatchEvent(pointerEvent('pointerup', { pointerId: 7, screenX: 900, screenY: 50, buttons: 0 }))
      await Promise.resolve()
    })
    expect(setPointerCapture).toHaveBeenCalledWith(7)
    expect(moveOverlay).toHaveBeenCalledWith({ x: 100, y: 200, width: 600, height: 240 }, 600, -350)
    expect(releasePointerCapture).toHaveBeenCalledWith(7)
  })
})

describe('SubtitleOverlay transcript display', () => {
  it('retains earlier long replies in a tall window, while allowing explicit compact subtitles', async () => {
    settings = { ...settings, bounds: { x: 0, y: 0, width: 920, height: 899 } }
    await renderOverlay()
    await act(async () => {
      for (let i = 0; i < 8; i++) transcriptListener?.({ id: `history-${i}`, sessionId: 'session-1', sourceMessageId: `history-${i}`, speaker: 'assistant', text: `Reply ${i}. ` + 'Learning a useful expression. '.repeat(8), status: 'complete', receivedAt: 'now' })
      transcriptListener?.({ id: 'setup', sessionId: 'session-1', sourceMessageId: 'setup', speaker: 'user', text: 'Hidden material', isSetup: true, status: 'complete', receivedAt: 'now' })
    })
    expect(container.querySelectorAll('.subtitle-line')).toHaveLength(8)
    expect(container.textContent).not.toContain('Hidden material')
    await act(async () => settingsListener?.({ ...settings, historyMode: 'compact' }))
    expect(container.querySelectorAll('.subtitle-line')).toHaveLength(1)
    await act(async () => settingsListener?.({ ...settings, historyMode: 'all' }))
    expect(container.querySelectorAll('.subtitle-line')).toHaveLength(8)
  })

  it('keeps the reading position during new replies and resumes following through the latest button', async () => {
    await renderOverlay()
    const box = container.querySelector<HTMLElement>('.subtitle-transcript')!
    Object.defineProperties(box, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 300 } })
    box.scrollTop = 200
    await act(async () => box.dispatchEvent(new Event('scroll', { bubbles: true })))
    const reply = { id: 'latest', sessionId: 'session-1', sourceMessageId: 'latest', speaker: 'assistant' as const, text: 'A new response', status: 'streaming' as const, receivedAt: 'now' }
    await act(async () => transcriptListener?.(reply))
    expect(box.scrollTop).toBe(200)
    const latest = container.querySelector<HTMLButtonElement>('.subtitle-jump-latest')!
    expect(latest.textContent).toContain('回到最新')
    await act(async () => latest.click())
    expect(box.scrollTop).toBe(1200)
    expect(container.querySelector('.subtitle-jump-latest')).toBeNull()
    await act(async () => transcriptListener?.({ ...reply, text: 'A new response continuing' }))
    expect(box.scrollTop).toBe(1200)
  })

  it('uses equal 57px text gutters without reserving extra wrapping width', () => {
    expect(subtitleCharactersPerLine(1664, 24)).toBe(64)
    expect(subtitleCharactersPerLine(320, 38)).toBe(10)
  })

  it('collapses paragraph breaks from an AI response in the compact overlay', async () => {
    await renderOverlay()

    const event = { id: 'event-1', sessionId: 'session-1', sourceMessageId: 'message-1', speaker: 'assistant' as const, text: 'First sentence.\n\nSecond sentence.', status: 'complete' as const, receivedAt: 'now' }
    await act(async () => { transcriptListener?.(event); await Promise.resolve() })

    expect(container.querySelector('.subtitle-text')?.textContent).toBe('First sentence. Second sentence.')
  })

  it('updates one assistant subtitle repeatedly before the reply is complete', async () => {
    practiceActive = true
    await renderOverlay()

    await act(async () => {
      transcriptListener?.({ id: 'stream-1', sessionId: 'session-1', sourceMessageId: 'assistant-stream', speaker: 'assistant', text: 'The weather', status: 'streaming', receivedAt: 'now' })
      await Promise.resolve()
    })
    expect(container.querySelector('.subtitle-text')?.textContent).toBe('The weather')
    expect(container.querySelector('.subtitle-sentence-save')).toBeNull()

    await act(async () => {
      transcriptListener?.({ id: 'stream-2', sessionId: 'session-1', sourceMessageId: 'assistant-stream', speaker: 'assistant', text: 'The weather is perfect for your interview.', status: 'streaming', receivedAt: 'later' })
      await Promise.resolve()
    })
    expect(container.querySelectorAll('.subtitle-line')).toHaveLength(1)
    expect(container.querySelector('.subtitle-text')?.textContent).toBe('The weather is perfect for your interview.')
    expect(container.querySelector('.subtitle-sentence-save')).toBeNull()

    await act(async () => {
      transcriptListener?.({ id: 'stream-3', sessionId: 'session-1', sourceMessageId: 'assistant-stream', speaker: 'assistant', text: 'The weather is perfect for your interview.', status: 'complete', receivedAt: 'done' })
      await Promise.resolve()
    })
    expect(container.querySelectorAll('.subtitle-line')).toHaveLength(1)
    expect(container.querySelector('.subtitle-sentence-save')).not.toBeNull()
  })

  it('marks an assistant subtitle that was interrupted by the user', async () => {
    await renderOverlay()

    const event = { id: 'event-2', sessionId: 'session-1', sourceMessageId: 'message-2', speaker: 'assistant' as const, text: 'I was still speaking.', status: 'complete' as const, interrupted: true, receivedAt: 'now' }
    await act(async () => { transcriptListener?.(event); await Promise.resolve() })

    expect(container.querySelector('.subtitle-line.interrupted b')?.textContent).toBe('陪练 · 已打断')
  })

  it.each(['text', 'voice'] as const)('saves a complete %s conversation sentence from the subtitle ending', async (mode) => {
    practiceActive = true
    practiceMode = mode
    await renderOverlay()

    const event = { id: 'event-save', sessionId: 'session-1', sourceMessageId: `message-${mode}`, speaker: 'assistant' as const, text: 'Keep this whole sentence.', status: 'complete' as const, receivedAt: 'now' }
    await act(async () => { transcriptListener?.(event); await Promise.resolve() })

    const save = container.querySelector<HTMLButtonElement>('.subtitle-sentence-save')!
    expect(save.textContent).toBe('收藏句子')
    await act(async () => { save.click(); await Promise.resolve(); await Promise.resolve() })

    expect(saveSessionSentence).toHaveBeenCalledWith(`message-${mode}`)
    expect(save.textContent).toBe('已收藏')
    expect(save.disabled).toBe(true)
  })
})

describe('floating companion controls', () => {
  const paused: CompanionState = { sessionId: 'session-1', paused: true, voiceReady: true, busy: false, source: { materialId: '00000000-0000-4000-8000-000000000001', sentenceId: '00000000-0000-4000-8000-000000000002', mode: 'listen', title: 'Video material', index: 0, quote: 'A useful expression.' } }
  it('shows the paused state and resumes the same discussion directly from a locked overlay', async () => {
    settings = { ...settings, locked: true }; practiceActive = true
    const resume = vi.fn(async () => ({ ...paused, paused: false })), pause = vi.fn(async () => paused), start = vi.fn()
    window.speaksub.companion = { state: vi.fn(async () => paused), onState: vi.fn(() => () => undefined), resume, pause, start } as unknown as SpeakSubApi['companion']
    await renderOverlay()
    expect(container.querySelector('.subtitle-companion-state')?.textContent).toContain('聊天已暂停')
    const button = container.querySelector<HTMLButtonElement>('.subtitle-companion-state button')!
    expect(button.textContent).toBe('继续语音聊天')
    await act(async () => button.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })))
    expect(setOverlayInteractive).toHaveBeenLastCalledWith(true)
    await act(async () => button.click())
    expect(resume).toHaveBeenCalledOnce(); expect(start).not.toHaveBeenCalled()
    expect(button.textContent).toBe('暂停聊天')
    await act(async () => button.click())
    expect(pause).toHaveBeenCalledOnce(); expect(button.textContent).toBe('继续语音聊天')
  })

  it('keeps live companion state when an older initial snapshot arrives', async () => {
    let finish!: (state: CompanionState) => void, listener!: (state: CompanionState | undefined) => void
    window.speaksub.companion = { state: vi.fn(() => new Promise(resolve => { finish = resolve })), onState: vi.fn(next => { listener = next; return () => undefined }) } as unknown as SpeakSubApi['companion']
    await renderOverlay()
    await act(async () => listener({ ...paused, paused: false }))
    await act(async () => finish(paused))
    expect(container.querySelector('.subtitle-companion-state')?.textContent).toContain('语音聊天中')
  })

  it('shows a failed resume and keeps retry available without reopening a discussion', async () => {
    const resume = vi.fn().mockRejectedValueOnce(new Error('语音连接未恢复，请打开网页。')).mockResolvedValueOnce({ ...paused, paused: false })
    window.speaksub.companion = { state: vi.fn(async () => paused), onState: vi.fn(() => () => undefined), resume } as unknown as SpeakSubApi['companion']
    await renderOverlay()
    await act(async () => container.querySelector<HTMLButtonElement>('.subtitle-companion-state button')!.click())
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('语音连接未恢复')
    const button = container.querySelector<HTMLButtonElement>('.subtitle-companion-state button')!
    expect(button.disabled).toBe(false); expect(button.textContent).toBe('继续语音聊天')
    await act(async () => button.click())
    expect(resume).toHaveBeenCalledTimes(2); expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(button.textContent).toBe('暂停聊天')
  })
})

describe('SubtitleOverlay text composer', () => {
  it('keeps the composer editable and sends a replacement while AI is replying', async () => {
    practiceActive = true
    const completeSends: Array<() => void> = []
    sendPracticeMessage.mockImplementation(() => new Promise<void>((resolve) => { completeSends.push(resolve) }))
    await renderOverlay()

    const form = container.querySelector<HTMLFormElement>('.subtitle-composer')!
    const input = form.querySelector<HTMLInputElement>('input')!
    const send = form.querySelector<HTMLButtonElement>('button')!
    expect(send.disabled).toBe(true)
    expect(form.getAttribute('aria-busy')).toBe('false')
    expect(form.querySelector('[aria-label="朗读 AI 回复"]')).toBeNull()

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Hello')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
    })
    expect(send.disabled).toBe(false)


    await act(async () => { send.click(); await Promise.resolve() })
    expect(sendPracticeMessage).toHaveBeenCalledWith('Hello')
    expect(input.disabled).toBe(false)
    expect(send.disabled).toBe(true)
    expect(form.getAttribute('aria-busy')).toBe('true')
    expect(send.textContent).toBe('发送')

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Wait')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
    })
    expect(send.disabled).toBe(false)
    expect(send.getAttribute('aria-label')).toBe('打断当前回复并发送')

    await act(async () => { send.click(); await Promise.resolve() })
    expect(sendPracticeMessage).toHaveBeenNthCalledWith(2, 'Wait')

    await act(async () => { completeSends[0](); await Promise.resolve() })
    expect(form.getAttribute('aria-busy')).toBe('true')

    await act(async () => { completeSends[1](); await Promise.resolve() })
    expect(form.getAttribute('aria-busy')).toBe('false')
  })
})


describe('subtitle wallpaper appearance', () => {
  it('keeps text opaque and derives readable paragraph surfaces for existing custom colors', () => {
    expect(subtitleLineBackground('#f1f6f3', .72)).toBe('rgba(10,28,22,0.72)')
    expect(subtitleLineBackground('#163943', .72)).toBe('rgba(247,253,251,0.72)')
  })
  it('selects a wallpaper through the application picker and retains its per-line backdrop', async () => {
    window.speaksub.chooseSubtitleWallpaper = vi.fn(async () => {
      settings = { ...settings, wallpaper: { id: 'a'.repeat(64) + '.png', position: 50, shade: .35, blur: 2, opacity: .5 }, lineOpacity: .65 }
      settingsListener?.(settings)
      return settings
    })
    await act(async () => { root.render(<SubtitleOverlay/>); await Promise.resolve() })
    await act(async () => container.querySelector<HTMLButtonElement>('.subtitle-appearance-toggle')!.click())
    const pick = [...container.querySelectorAll('button')].find(b => b.textContent === '选择本地壁纸')!
    await act(async () => pick.click())
    expect(window.speaksub.chooseSubtitleWallpaper).toHaveBeenCalledOnce()
    expect(container.querySelector('img')?.getAttribute('src')).toBe('speakhub-wallpaper://local/' + 'a'.repeat(64) + '.png')
    expect(container.querySelector<HTMLElement>('.subtitle-shell')!.style.opacity).toBe('')
    expect(container.querySelector<HTMLElement>('.subtitle-shell')!.style.getPropertyValue('--assistant-background')).toContain('0.65')
    const remove = [...container.querySelectorAll('button')].find(b => b.textContent === '移除壁纸')!
    await act(async () => remove.click())
    expect(updateSubtitle).toHaveBeenCalledWith({ wallpaper: undefined })
    expect(container.querySelector('.subtitle-wallpaper-layer')).toBeNull()
  })
})


it('selects a specific sentence and nonadjacent words from the subtitle source message', async () => {
  practiceActive = true
  await act(async () => root.render(<SubtitleOverlay/>))
  await act(async () => transcriptListener?.({ id: 'ann-event', sessionId: 'session-1', sourceMessageId: 'ann-source', speaker: 'assistant', text: 'Hello. Take your shoes off.', status: 'complete', receivedAt: 'now' }))
  const click = async (label: string) => act(async () => { const button = [...container.querySelectorAll('button')].find(b => b.textContent === label)!; expect(button).toBeTruthy(); button.click() })
  await click('批注'); await click('Take'); await click('off'); await click('保存收藏')
  expect(window.speaksub.saveTextAnnotation).toHaveBeenCalledWith(expect.objectContaining({ source: { type: 'session', sessionId: 'session-1', messageId: 'ann-source' }, words: [1, 4], wholeSentence: false }))
  await click('批注'); await click('第 2 句'); await click('保存收藏')
  expect(window.speaksub.saveTextAnnotation).toHaveBeenLastCalledWith(expect.objectContaining({ words: [1, 2, 3, 4], wholeSentence: true }))
})
