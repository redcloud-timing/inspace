// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TrainerCompanionPanel } from './TrainerCompanionPanel'
import type { CompanionState } from '../shared/trainer-companion'
import type { TrainerMaterial } from '../shared/trainer'
import type { SpeakSubApi, TranscriptEvent } from '../shared/types'
import { defaultSubtitlePreferences } from '../shared/defaults'

let root: ReturnType<typeof createRoot>, container: HTMLDivElement, material: TrainerMaterial
let state: CompanionState | undefined, ready: boolean
let connectionListener: Parameters<SpeakSubApi['onConnectionState']>[0]
let transcriptListener: Parameters<SpeakSubApi['onTranscript']>[0]
let stateListener: Parameters<SpeakSubApi['companion']['onState']>[0]
let events: TranscriptEvent[]
const noop = () => () => {}
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container); ready = true; state = undefined; events = []
  material = { id: 'm', title: 'Video', kind: 'video', offset: 0, createdAt: 'now', updatedAt: 'now', sentences: [{ id: 'one', text: 'You make time.' }, { id: 'two', text: 'Start with a small change.' }], progress: { mode: 'listen', index: 0, rate: 1, loop: false, accent: 'en-US', voice: 'en-US-AvaNeural' } }
  const makeState = (mode = material.progress.mode): CompanionState => ({ sessionId: 'session', source: { materialId: 'm', sentenceId: 'one', index: 0, title: 'Video', quote: 'You make time.', mode }, coverage: { first: 0, last: 1, total: 2 }, paused: false, busy: false, voiceReady: true })
  window.speaksub = {
    companion: { state: async () => state, start: vi.fn(async request => { state = makeState(request.mode); stateListener(state); return state }), context: vi.fn(async () => { state = { ...state!, source: { ...state!.source, sentenceId: 'two', quote: 'Start with a small change.', index: 1 }, paused: true }; stateListener(state); return state }), pause: vi.fn(async () => { state = { ...state!, paused: true }; stateListener(state); return state }), resume: vi.fn(async () => state!), onState: (listener: Parameters<SpeakSubApi['companion']['onState']>[0]) => { stateListener = listener; return () => {} } },
    getState: async () => ({ session: state ? { id: 'session', trainerContext: state.source } : undefined, events, settings: defaultSubtitlePreferences, lifecycle: 'idle', connection: { ready } }),
    onTranscript: (listener: Parameters<SpeakSubApi['onTranscript']>[0]) => { transcriptListener = listener; return () => {} }, onConnectionState: (listener: Parameters<SpeakSubApi['onConnectionState']>[0]) => { connectionListener = listener; return () => {} }, onPracticeEnded: noop, onAutomationStatus: noop, onSubtitleSettings: noop,
    showConnectionPage: vi.fn(async () => ({}))
  } as unknown as SpeakSubApi
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks() })
const render = () => act(async () => { root.render(<TrainerCompanionPanel material={material} blocked={false} onBusy={() => {}}/>); await Promise.resolve() })
const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(label))!
describe('video companion panel', () => {
  it('keeps the existing conversation until the learner explicitly adds the next sentence', async () => {
    await render(); await act(async () => button('开启语音陪练').click())
    const event: TranscriptEvent = { id: 'e', sessionId: 'session', sourceMessageId: 'e', text: 'I enjoy reading.', speaker: 'user', status: 'complete', receivedAt: 'now' }
    events = [event]; await act(async () => transcriptListener(event))
    material = { ...material, progress: { ...material.progress, index: 1, mode: 'flow' } }; await render()
    expect(container.textContent).toContain('本地学到：第 2 句'); expect(container.textContent).toContain('AI 当前聚焦：第 1 句'); expect(container.textContent).toContain('已发送全文：共 2 句'); expect(container.textContent).toContain('I enjoy reading.')
    expect(container.textContent).toContain('精听陪练 · 沿用本次方式'); expect(window.speaksub.companion.context).not.toHaveBeenCalled()
    await act(async () => button('聊当前句').click())
    expect(window.speaksub.companion.context).toHaveBeenCalledWith({ sessionId: 'session', materialId: 'm', sentenceId: 'two' })
    expect(container.textContent).toContain('AI 当前聚焦：第 2 句'); expect(container.textContent).toContain('I enjoy reading.')
    expect(window.speaksub.companion.start).toHaveBeenCalledOnce()
  })
  it('preserves an explicit start request across the login flow', async () => {
    ready = false; await render(); await act(async () => button('连接 ChatGPT').click())
    expect(window.speaksub.companion.start).not.toHaveBeenCalled()
    ready = true; await act(async () => connectionListener({ ready: true, pageVisible: false, activeProvider: 'chatgpt-web', providers: { 'chatgpt-web': true } }))
    expect(window.speaksub.companion.start).toHaveBeenCalledWith({ materialId: 'm', sentenceId: 'one', mode: 'listen' })
  })
  it('hides the blind-listening source and system prompts while retaining real turns', async () => {
    material.progress.mode = 'blind'; await render(); await act(async () => button('开启语音陪练').click())
    const setup: TranscriptEvent = { id: 'setup', sessionId: 'session', sourceMessageId: 'setup', text: 'Raw hidden material You make time.', isSetup: true, speaker: 'user', status: 'complete', receivedAt: 'now' }
    await act(async () => transcriptListener(setup))
    expect(container.textContent).not.toContain('You make time.')
    expect(container.textContent).not.toContain('Raw hidden material')
    await act(async () => button('收起').click())
    expect(window.speaksub.companion.pause).toHaveBeenCalledOnce()
    expect(button('展开')).toBeDefined()
  })
})
