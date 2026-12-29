import type { CompanionRequest, CompanionSource, CompanionState } from '../shared/trainer-companion'
import { companionContextSchema, companionMaterial, companionModeLabels, companionRequestSchema } from '../shared/trainer-companion'
import type { TrainerMaterial } from '../shared/trainer'
import type { PracticeProfile, PracticeSession, PracticeStartResult } from '../shared/types'
import type { PromptOverrides } from '../shared/prompt-templates'

interface Dependencies {
  promptOverrides?(): PromptOverrides
  material(id: string): TrainerMaterial
  session(): PracticeSession | undefined
  unavailable(): boolean
  start(profile: PracticeProfile): Promise<PracticeStartResult>
  pauseAudio(): Promise<void>
  resumeAudio(startVoice: boolean): Promise<void>
  prepareMedia(): Promise<void>
  send(prompt: string, source: CompanionSource): Promise<void>
  changed(state: CompanionState | undefined): void
}

/** One discussion shares the existing practice/archive pipeline and the same web chat. */
export class TrainerCompanion {
  private current?: CompanionState
  private operating = false
  constructor(private readonly d: Dependencies) {}
  get state(): CompanionState | undefined { return this.current ? structuredClone(this.current) : undefined }
  get busy(): boolean { return this.operating }
  get recordingBlocked(): boolean { return Boolean(this.d.session()) && (!this.current || !this.current.paused) }
  clear(): void { this.current = undefined; this.d.changed(undefined) }
  private announce(): void { if (this.current) this.current.busy = this.operating; this.d.changed(this.state) }
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.operating) throw new Error('陪练正在切换，请稍候。')
    this.operating = true; this.announce()
    try { return await work() } finally { this.operating = false; this.announce() }
  }
  private active(): CompanionState {
    if (!this.current || this.d.session()?.id !== this.current.sessionId) throw new Error('当前没有视频陪练，请先开启。')
    return this.current
  }
  start(input: CompanionRequest): Promise<CompanionState> {
    return this.exclusive(async () => {
      const request = companionRequestSchema.parse(input)
      if (this.d.session()) throw new Error('请先结束当前 AI 对话，再开启新的材料陪练。')
      if (this.d.unavailable()) throw new Error('请等待训练处理或复盘结束，再开始陪练。')
      const { source, prompt, coverage } = companionMaterial(this.d.material(request.materialId), request.sentenceId, request.mode, true, this.d.promptOverrides?.())
      await this.d.prepareMedia()
      const result = await this.d.start({ topic: `${companionModeLabels[source.mode]} · ${source.title}`.slice(0, 80), source: 'chatgpt-web', mode: 'voice', correctionStrength: 'light', prompt, trainerContext: source })
      this.current = { sessionId: result.session.id, source, coverage, paused: !result.voiceStarted, voiceReady: result.voiceStarted, busy: true,
        warning: result.voiceStarted ? undefined : result.warning ?? '材料已发送，语音尚未开启。可在当前讨论中重试语音。' }
      if (!result.voiceStarted) await this.d.pauseAudio()
      return this.state!
    }).then(() => this.state!)
  }
  pause(): Promise<CompanionState | undefined> {
    return this.exclusive(async () => {
      if (!this.current) return undefined
      const state = this.active()
      await this.d.pauseAudio(); state.paused = true
      return this.state
    }).then(() => this.state)
  }
  resume(): Promise<CompanionState> {
    return this.exclusive(async () => {
      const state = this.active()
      if (this.d.unavailable()) throw new Error('请等待当前训练或复盘处理结束，再继续聊天。')
      await this.d.prepareMedia()
      if (this.d.unavailable()) throw new Error('跟读结果正在处理，完成后可继续聊天。')
      try {
        // prepareMedia also waits for queued progress saves, including overlay resumes.
        const material = this.d.material(state.source.materialId)
        if (state.source.mode !== 'flow') await this.syncContext(material, material.sentences[material.progress.index].id)
        await this.d.resumeAudio(!state.voiceReady)
      }
      catch (e) { await this.d.pauseAudio().catch(() => undefined); state.paused = true; state.warning = e instanceof Error ? e.message : '语音未能开启，请重试。'; throw e }
      state.voiceReady = true; state.paused = false; state.warning = undefined
      return this.state!
    }).then(() => this.state!)
  }
  context(input: unknown): Promise<CompanionState> {
    return this.exclusive(async () => {
      const request = companionContextSchema.parse(input), state = this.active()
      if (this.d.unavailable()) throw new Error('请等待训练处理或复盘结束，再补充句子。')
      if (request.sessionId !== state.sessionId || request.materialId !== state.source.materialId) throw new Error('这次陪练属于另一份材料，请先结束原讨论。')
      await this.d.prepareMedia()
      const resume = !state.paused
      try {
        await this.syncContext(this.d.material(request.materialId), request.sentenceId)
        if (resume) {
          await this.d.resumeAudio(!state.voiceReady)
          state.voiceReady = true; state.paused = false
        }
      } catch (error) {
        await this.d.pauseAudio().catch(() => undefined); state.paused = true
        state.warning = error instanceof Error ? error.message : '句子同步未完成，请重试。'
        throw error
      }
      return this.state!
    }).then(() => this.state!)
  }
  private async syncContext(material: TrainerMaterial, sentenceId: string): Promise<void> {
    const state = this.active()
    if (sentenceId === state.source.sentenceId) return
    const { source, prompt, coverage } = companionMaterial(material, sentenceId, state.source.mode, false, this.d.promptOverrides?.())
    await this.d.pauseAudio(); state.paused = true; this.announce()
    try {
      // Only advance acknowledged coverage/focus after submission in this same chat.
      await this.d.send(prompt, source)
      state.source = source; state.coverage = coverage; state.warning = undefined
    } catch (error) {
      state.warning = `句子同步未完成，请重试。${error instanceof Error ? error.message : ''}`
      throw error
    }
  }
  async settle(): Promise<void> {
    if (!this.current) { if (this.operating) throw new Error('请等待陪练启动完成，或取消启动。'); return }
    await this.exclusive(async () => {
      const state = this.active()
      await this.d.pauseAudio(); state.paused = true; this.announce()
      await this.d.prepareMedia()
    })
  }
}
