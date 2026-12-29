import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { TrainerCompanion } from './trainer-companion'
import { companionMaterial, type CompanionSource } from '../shared/trainer-companion'
import type { TrainerMaterial } from '../shared/trainer'
import type { PracticeProfile, PracticeSession } from '../shared/types'
import { SpeakSubStore } from './store'
import { conversationSchema } from '../shared/learning-transfer'
import type { PromptOverrides } from '../shared/prompt-templates'

function material(): TrainerMaterial {
  return { id: randomUUID(), title: 'Making time', kind: 'video', offset: 20, url: 'https://example.com/video', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    sentences: Array.from({ length: 9 }, (_, i) => ({ id: randomUUID(), text: `Sentence ${i + 1} about our daily life.`, start: i * 3, end: i * 3 + 2 })),
    progress: { index: 4, mode: 'listen', rate: 1, accent: 'en-US', voice: 'en-US-AvaNeural', loop: false } }
}
function fixture() {
  const m = material(); let session: PracticeSession | undefined
  const d = { material: vi.fn(() => m), session: () => session, unavailable: vi.fn(() => false),
    start: vi.fn(async (profile: PracticeProfile) => { session = { id: randomUUID(), startedAt: new Date().toISOString(), ...profile }; return { session, voiceStarted: true, source: 'chatgpt-web' as const, mode: 'voice' as const } }),
    pauseAudio: vi.fn(async () => {}), resumeAudio: vi.fn(async (_start: boolean) => {}), stopVoice: vi.fn(async () => {}), prepareMedia: vi.fn(async () => {}), send: vi.fn(async (_prompt: string, _source: CompanionSource) => {}), changed: vi.fn() }
  return { m, d, companion: new TrainerCompanion(d), request: { materialId: m.id, sentenceId: m.sentences[4].id, mode: 'listen' as const } }
}
describe('video companion context and lifecycle', () => {
  it('sends full coaching once and only progress/followup templates on sentence changes', async () => {
    const f = fixture()
    let overrides: PromptOverrides = { 'video.start': '启动角色测试', 'video.listen': '精听方式测试', 'video.context': '更新接续测试', 'video.followup': '更新接话测试' }
    const companion = new TrainerCompanion({ ...f.d, promptOverrides: () => overrides })
    const started = await companion.start(f.request)
    const first = f.d.start.mock.calls[0][0].prompt!
    expect(first).toContain('启动角色测试'); expect(first).toContain('精听方式测试'); expect(first).not.toContain('更新接续测试')
    overrides = { ...overrides, 'video.general': '最新保存的交流要求' }
    f.m.progress.index = 5
    await companion.context({ sessionId: started.sessionId, materialId: f.m.id, sentenceId: f.m.sentences[5].id })
    const next = f.d.send.mock.calls[0][0]
    for (const text of ['更新接续测试', '更新接话测试', '第 6 句']) expect(next).toContain(text)
    for (const text of ['最新保存的交流要求', '精听方式测试', '启动角色测试', f.m.sentences[5].text]) expect(next).not.toContain(text)
    await companion.resume(); expect(f.d.send).toHaveBeenCalledOnce(); expect(f.d.start).toHaveBeenCalledOnce()
  })
  it('keeps an acknowledged discussion after voice startup fails and retries voice without resending', async () => {
    const { companion, request, d } = fixture(), originalStart = d.start.getMockImplementation()!
    d.start.mockImplementationOnce(async profile => ({ ...await originalStart(profile), voiceStarted: false, warning: '网页语音暂未确认。' }))
    const result = await companion.start(request)
    expect(result.warning).toBe('网页语音暂未确认。'); expect(result.paused).toBe(true); expect(result.voiceReady).toBe(false)
    await companion.resume()
    expect(companion.state?.sessionId).toBe(result.sessionId); expect(companion.state?.warning).toBeUndefined()
    expect(d.start).toHaveBeenCalledOnce(); expect(d.send).not.toHaveBeenCalled(); expect(d.resumeAudio).toHaveBeenCalledWith(true)
  })
  it('provides complete short materials while preserving each entrance mode and focus', () => {
    const m = material()
    for (const mode of ['blind', 'listen', 'shadow'] as const) {
      const result = companionMaterial(m, m.sentences[4].id, mode, true)
      expect(result.prompt).toContain('Sentence 3'); expect(result.prompt).toContain('Sentence 7')
      m.sentences.forEach(s => expect(result.prompt).toContain(s.text))
      expect(result.coverage).toEqual({ first: 0, last: 8, total: 9 })
      expect(result.source.start).toBe(32); expect(result.source.mode).toBe(mode)
    }
    const full = companionMaterial(m, m.sentences[4].id, 'flow', true)
    m.sentences.forEach(s => expect(full.prompt).toContain(s.text))
    expect(full.prompt).toContain('完整文章')
    expect(companionMaterial(m, m.sentences[0].id, 'blind', true).prompt).toContain('不要开场复述')
  })
  it('refuses oversized full content explicitly instead of truncating or starting a chat', async () => {
    const { m, d, companion, request } = fixture()
    m.sentences.forEach(s => { s.text = 'a'.repeat(10000) })
    await expect(companion.start({ ...request, mode: 'flow' })).rejects.toThrow('没有截断')
    expect(d.start).not.toHaveBeenCalled()
  })
  it('keeps the same session and entrance mode when adding another sentence', async () => {
    const { m, d, companion, request } = fixture()
    const started = await companion.start(request)
    m.progress.mode = 'flow'
    m.progress.index = 5
    const next = await companion.context({ sessionId: started.sessionId, materialId: m.id, sentenceId: m.sentences[5].id })
    expect(next.sessionId).toBe(started.sessionId); expect(next.source.mode).toBe('listen')
    expect(next.source.index).toBe(5); expect(next.paused).toBe(false); expect(next.voiceReady).toBe(true)
    expect(d.start).toHaveBeenCalledOnce(); expect(d.stopVoice).not.toHaveBeenCalled()
    await companion.resume(); expect(d.resumeAudio).toHaveBeenCalledWith(false)
    expect(companion.state?.paused).toBe(false)
  })
  it('prevents stale-session and different-material updates', async () => {
    const { m, companion, request, d } = fixture(); const started = await companion.start(request)
    await expect(companion.context({ sessionId: randomUUID(), materialId: m.id, sentenceId: m.sentences[6].id })).rejects.toThrow('另一份材料')
    await expect(companion.context({ sessionId: started.sessionId, materialId: randomUUID(), sentenceId: m.sentences[6].id })).rejects.toThrow('另一份材料')
    expect(d.send).not.toHaveBeenCalled()
  })
  it('leaves the old source and muted audio after a failed context send, then can resume', async () => {
    const { m, companion, request, d } = fixture(); const started = await companion.start(request)
    d.send.mockRejectedValueOnce(new Error('offline'))
    await expect(companion.context({ sessionId: started.sessionId, materialId: m.id, sentenceId: m.sentences[6].id })).rejects.toThrow('offline')
    expect(companion.state?.source.sentenceId).toBe(request.sentenceId)
    expect(companion.state?.paused).toBe(true); expect(companion.state?.busy).toBe(false)
    await companion.resume(); expect(d.resumeAudio).toHaveBeenCalledWith(false)
  })
  it('does not resume microphone or sound without a renderer media-stop acknowledgement', async () => {
    const { companion, request, d } = fixture(); await companion.start(request); await companion.pause()
    d.prepareMedia.mockRejectedValueOnce(new Error('录音仍在保存'))
    await expect(companion.resume()).rejects.toThrow('录音仍在保存')
    expect(d.resumeAudio).not.toHaveBeenCalled(); expect(companion.state?.paused).toBe(true)
    expect(companion.recordingBlocked).toBe(false)
  })
  it('syncs only the final persisted position before resuming, then does not resend unchanged focus', async () => {
    const { companion, request, d, m } = fixture()
    const started = await companion.start(request)
    await companion.pause()
    // Represents queued navigation saves flushed by the media-stop handshake.
    d.prepareMedia.mockImplementationOnce(async () => { m.progress.index = 8 })
    d.resumeAudio.mockImplementationOnce(async () => {
      expect(d.send).toHaveBeenCalledOnce()
      expect(companion.state?.source.sentenceId).toBe(m.sentences[8].id)
    })
    await companion.resume()
    expect(d.send.mock.calls[0][0]).toContain('接下来进行到第 9 句')
    expect(d.send.mock.calls[0][0]).not.toContain(m.sentences[8].text)
    expect(companion.state?.sessionId).toBe(started.sessionId)
    expect(companion.state?.paused).toBe(false)
    await companion.pause(); await companion.resume()
    expect(d.send).toHaveBeenCalledOnce(); expect(d.start).toHaveBeenCalledOnce()
  })
  it('provides a long material once and retries only the failed progress message', async () => {
    const { companion, request, d, m } = fixture()
    m.sentences = Array.from({ length: 100 }, (_, i) => ({ id: randomUUID(), text: `${i}: ${'a'.repeat(300)}` }))
    m.progress.index = 0
    const started = await companion.start({ ...request, sentenceId: m.sentences[0].id })
    await companion.pause(); m.progress.index = 80
    d.send.mockRejectedValueOnce(new Error('offline'))
    await expect(companion.resume()).rejects.toThrow('offline')
    expect(companion.state?.source).toEqual(started.source)
    expect(companion.state?.coverage).toEqual(started.coverage)
    expect(companion.state?.paused).toBe(true); expect(companion.state?.voiceReady).toBe(true)
    expect(d.resumeAudio).not.toHaveBeenCalled()
    await companion.resume()
    expect(d.send).toHaveBeenCalledTimes(2)
    expect(d.send.mock.calls[1][0]).toContain('接下来进行到第 81 句')
    expect(d.send.mock.calls[1][0]).not.toContain(m.sentences[80].text)
    expect(companion.state?.coverage).toEqual({ first: 0, last: 99, total: 100 })
    expect(d.start.mock.calls[0][0].prompt).toContain(m.sentences[99].text)
    expect(d.stopVoice).not.toHaveBeenCalled()
    expect(companion.state?.source.sentenceId).toBe(m.sentences[80].id)
    expect(companion.state?.warning).toBeUndefined(); expect(companion.state?.paused).toBe(false)
  })
  it('does not resend acknowledged context when only reopening voice fails', async () => {
    const { companion, request, d, m } = fixture()
    await companion.start(request); await companion.pause(); m.progress.index = 7
    d.resumeAudio.mockRejectedValueOnce(new Error('voice unavailable'))
    await expect(companion.resume()).rejects.toThrow('voice unavailable')
    expect(companion.state?.source.sentenceId).toBe(m.sentences[7].id)
    expect(companion.state?.paused).toBe(true)
    await companion.resume(); expect(d.send).toHaveBeenCalledOnce()
  })
  it('preserves an explicit pause when navigation sends a progress message', async () => {
    const { companion, request, d, m } = fixture()
    const started = await companion.start(request); await companion.pause(); m.progress.index = 5
    await companion.context({ sessionId: started.sessionId, materialId: m.id, sentenceId: m.sentences[5].id })
    expect(companion.state?.paused).toBe(true); expect(companion.state?.voiceReady).toBe(true)
    expect(d.resumeAudio).not.toHaveBeenCalled(); expect(d.stopVoice).not.toHaveBeenCalled()
    await companion.resume(); expect(d.send).toHaveBeenCalledOnce(); expect(d.resumeAudio).toHaveBeenCalledWith(false)
  })
  it('leaves full-article flow free of per-sentence sends', async () => {
    const { companion, request, d, m } = fixture()
    await companion.start({ ...request, mode: 'flow' }); await companion.pause(); m.progress.index = 8
    await companion.resume(); expect(d.send).not.toHaveBeenCalled()
  })
  it('serializes switching and refuses another start while a session exists', async () => {
    const { companion, request, d } = fixture(); await companion.start(request)
    await expect(companion.start(request)).rejects.toThrow('结束当前')
    let finish!: () => void
    d.pauseAudio.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pausing = companion.pause()
    await expect(companion.resume()).rejects.toThrow('正在切换')
    finish(); await pausing; expect(companion.state?.busy).toBe(false)
  })
  it('persists per-turn video sources through restart, review edits and the transfer contract', () => {
    const directory = mkdtempSync(join(tmpdir(), 'speakhub-companion-'))
    try {
      const m = material(), source = companionMaterial(m, m.sentences[4].id, 'listen', true).source
      const store = new SpeakSubStore(directory)
      const session = store.createSession({ topic: 'Video', correctionStrength: 'light', source: 'chatgpt-web', mode: 'voice', trainerContext: source })
      store.upsertEvent({ id: randomUUID(), sessionId: session.id, sourceMessageId: 'turn', speaker: 'user', text: 'I enjoy reading.', status: 'complete', receivedAt: new Date().toISOString(), trainerContext: source })
      const next = companionMaterial(m, m.sentences[5].id, 'listen', false).source
      store.updateTrainerContext({ ...session, trainerContext: next }); store.endSession({ ...session, trainerContext: next }); store.finalizeSession(session.id)
      const restarted = new SpeakSubStore(directory)
      restarted.saveReview(session.id, { topic: 'Video', summary: '很好', issues: [], vocabulary: [], nextPractice: '继续' })
      const detail = new SpeakSubStore(directory).getSessionDetail(session.id)
      expect(detail.trainerContext).toEqual(next); expect(detail.transcript[0].trainerContext).toEqual(source)
      expect(conversationSchema.parse(detail).transcript[0].trainerContext).toEqual(source)
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
