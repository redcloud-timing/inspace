import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { calendarStamp } from '../shared/learning-calendar'
import { studyTraceSchema, type StudyTrace } from '../shared/study-selector'
import { cardAudioTexts } from '../shared/card-audio'
import type { SessionArchiveDetail, VocabularyItem } from '../shared/types'
import {
  notebookSchema, type NotebookData, cardUpdateSchema, createCardSchema, editCardSchema,
  learningTurns, localDateKey, scheduledCard,
  type CardAIUpdate, type CardEvent, type CardRating, type CreateCardInput, type EditCardInput,
  type LearningCard, type LearningDay, type LearningNotebookView
} from '../shared/learning-notebook'

const empty = (): NotebookData => ({ version: 1, cards: [], events: [], interests: '', minutes: 8, practices: [] })
const normalized = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase()

/** Durable learning state is separate from the rebuildable archive search index. */
export class LearningNotebook {
  onCardsChanged?: (cards: LearningCard[]) => void
  private data: NotebookData
  private readonly path: string
  private recovered = false
  constructor(directory: string, private readonly now: () => Date = () => new Date()) {
    mkdirSync(directory, { recursive: true })
    this.path = join(directory, 'learning-notebook.json')
    this.data = this.read()
    for (const event of this.data.events) event.calendar ??= calendarStamp(event.at, 'inferred')
  }
  snapshot(): NotebookData { return structuredClone(this.data) }
  restore(input: NotebookData): void { this.transaction(() => { this.data = notebookSchema.parse(input) }) }
  private read(): NotebookData {
    let found = false
    for (const path of [this.path, `${this.path}.bak`]) {
      if (!existsSync(path)) continue
      found = true
      try {
        const data = notebookSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
        this.recovered = path.endsWith('.bak')
        return data
      } catch { /* Try the backup without overwriting either file. */ }
    }
    if (found) throw new Error('卡片档案及备份无法读取。原文件已保留，请恢复备份后重试。')
    return empty()
  }
  private transaction<T>(action: () => T): T {
    const before = structuredClone(this.data)
    try {
      const result = action()
      if (JSON.stringify(before) === JSON.stringify(this.data)) return structuredClone(result)
      notebookSchema.parse(this.data)
      writeFileSync(`${this.path}.tmp`, JSON.stringify(this.data, null, 2), 'utf8')
      if (existsSync(this.path) && !this.recovered) copyFileSync(this.path, `${this.path}.bak`)
      renameSync(`${this.path}.tmp`, this.path)
      this.recovered = false
      // Notify only after durable commit. Background audio cannot roll back or
      // fail a saved card, and review-only changes need no new synthesis.
      try {
        const previous = new Map(before.cards.map(card => [card.id, JSON.stringify(cardAudioTexts(card))]))
        const changed = this.data.cards.filter(card => previous.get(card.id) !== JSON.stringify(cardAudioTexts(card)))
        if (changed.length) this.onCardsChanged?.(structuredClone(changed))
      } catch { /* Audio is optional; saving learning content takes precedence. */ }
      return structuredClone(result)
    } catch (error) { this.data = before; throw error }
  }
  private requireCard(id: string): LearningCard {
    const card = this.data.cards.find(item => item.id === id)
    if (!card) throw new Error('这张卡片不存在，请刷新学习中心。')
    return card
  }
  private event(card: LearningCard, type: CardEvent['type'], note: string, extra: Partial<CardEvent> = {}): void {
    const at = extra.at ?? this.now().toISOString()
    this.data.events.push({ id: randomUUID(), cardId: card.id, at, type, note, snapshot: structuredClone(card),
      calendar: calendarStamp(at, extra.at ? 'inferred' : 'recorded'), actor: type === 'ai-updated' ? 'ai' : extra.sourceKey ? 'import' : 'user',
      schedulerVersion: 'heuristic-1', ...extra })
  }
  private touch(card: LearningCard): void { card.updatedAt = this.now().toISOString(); card.revision++ }
  private add(input: CreateCardInput, at: string, sourceKey?: string, basis: 'recorded' | 'inferred' = 'recorded', bookSource?: LearningCard['bookSource']): LearningCard {
    const card: LearningCard = {
      ...(bookSource ? { bookSource } : {}),
      title: input.title, kind: input.kind, goal: input.goal ?? `在自己的生活中使用「${input.title}」`,
      explanation: input.explanation ?? '', personal: input.personal ?? '', example: input.example ?? '',
      examplePinned: input.examplePinned ?? false, question: input.question ?? '',
      ...(input.cue ? { cue: input.cue } : {}),
      ...(input.wordDetails ? { wordDetails: input.wordDetails } : {}),
      ...(input.annotation ? { annotation: input.annotation } : {}),
      ...(input.sourceSelection ? { sourceSelection: input.sourceSelection } : {}),
      ...(input.kind === 'word' && input.materialSource ? { wordDetails: { ...input.wordDetails, originalSentence: input.wordDetails?.originalSentence || input.materialSource.quote } } : {}),
      id: randomUUID(), createdAt: at, updatedAt: at, status: input.status ?? 'learning',
      nextReviewAt: at, intervalDays: 0, repetitions: 0, revision: 0
    }
    this.data.cards.push(card)
    this.event(card, 'created', bookSource ? '从书籍精读收藏了重点' : input.materialSource ? '从视频口语训练收藏了重点' : basis === 'inferred' ? '从原有收藏保留到重点卡片' : '标记了一个值得再学的重点', { at, calendar: calendarStamp(at, basis), actor: basis === 'inferred' ? 'import' : 'user', source: input.source, materialSource: input.materialSource, sourceKey })
    return card
  }
  create(input: CreateCardInput): LearningCard {
    return this.transaction(() => this.add(createCardSchema.parse(input), this.now().toISOString()))
  }
  captureBook(source: NonNullable<LearningCard['bookSource']>, term?: string): LearningCard {
    const title = term === undefined ? source.quote.slice(0, 500) : z.string().trim().min(1).max(120).parse(term)
    if (!source.quote.toLowerCase().includes(title.toLowerCase())) throw new Error('收藏内容必须来自原句。')
    const key = ['book', source.id, source.chapter, source.paragraph, source.offset, term ? normalized(title) : ''].join(':')
    return this.transaction(() => {
      const previous = this.data.events.find(event => event.sourceKey === key)
      if (previous) return this.requireCard(previous.cardId)
      const kind = term && !/\s/.test(term) ? 'word' : 'expression'
      return this.add(createCardSchema.parse({ title, kind, example: source.quote.slice(0, 1500), examplePinned: true,
        wordDetails: { originalSentence: source.quote } }), this.now().toISOString(), key, 'recorded', source)
    })
  }
  captureMaterial(input: CreateCardInput): LearningCard {
    const parsed = createCardSchema.parse(input)
    if (!parsed.materialSource) throw new Error('缺少材料来源。')
    const sourceKey = `material:${parsed.materialSource.materialId}:${parsed.materialSource.sentenceId}:${parsed.kind}:${normalized(parsed.title)}`
    return this.transaction(() => {
      const previous = this.data.events.find(event => event.sourceKey === sourceKey)
      if (previous) return this.requireCard(previous.cardId)
      return this.add(parsed, this.now().toISOString(), sourceKey)
    })
  }
  captureAnnotation(input: CreateCardInput, sourceKey: string): LearningCard {
    const parsed = createCardSchema.parse(input)
    if (!parsed.source && !parsed.materialSource) throw new Error('缺少批注来源。')
    return this.transaction(() => {
      const previous = this.data.events.find(event => event.sourceKey === sourceKey)
      if (!previous) return this.add(parsed, this.now().toISOString(), sourceKey)
      const card = this.requireCard(previous.cardId)
      if (parsed.annotation && !(`\n${card.annotation ?? ''}\n`).includes(`\n${parsed.annotation}\n`)) {
        const annotation = card.annotation ? `${card.annotation}\n${parsed.annotation}` : parsed.annotation
        if (annotation.length > 2000) throw new Error('已有批注较长，请在卡片中编辑后再保存。')
        const before = structuredClone(card)
        card.annotation = annotation; this.touch(card)
        this.event(card, 'edited', '补充了自己的批注', { before })
      }
      return card
    })
  }
  edit(id: string, input: EditCardInput): LearningCard {
    const parsed = editCardSchema.parse(input)
    return this.transaction(() => {
      const card = this.requireCard(id)
      if (card.revision !== parsed.revision) throw new Error('卡片刚刚发生变化，请重新打开后编辑。')
      const before = structuredClone(card)
      const changedGoal = card.goal !== parsed.goal || card.title !== parsed.title || card.kind !== parsed.kind
      if (card.title !== parsed.title || card.wordDetails?.originalSentence !== parsed.wordDetails?.originalSentence) { delete parsed.sourceSelection; delete card.sourceSelection }
      Object.assign(card, parsed)
      if (changedGoal) { card.intervalDays = 0; card.repetitions = 0; card.lastRating = undefined; card.nextReviewAt = this.now().toISOString() }
      this.touch(card)
      this.event(card, 'edited', changedGoal ? '学习目标已修改，重新安排练习' : '更新了卡片内容或学习状态', { before })
      return card
    })
  }
  rate(id: string, rating: CardRating): LearningCard {
    return this.transaction(() => {
      const card = this.requireCard(id)
      if (card.status !== 'learning') throw new Error('请先把卡片加入学习。')
      const before = structuredClone(card)
      Object.assign(card, scheduledCard(card, rating, this.now())); this.touch(card)
      this.event(card, 'reviewed', rating === 'remembered' ? '记住了' : `自评：${rating === 'again' ? '还没想起' : rating === 'hint' ? '需要提示' : '独立想起'}`, { before, schedulerVersion:rating === 'remembered' ? 'compact-2' : 'heuristic-1' })
      return card
    })
  }
  recordStudy(id: string, revision: number, input: StudyTrace): void {
    const study = studyTraceSchema.parse(input)
    this.transaction(() => {
      if (this.data.events.some(event => event.study?.offerId === study.offerId && event.study.action === study.action)) return
      const card = this.requireCard(id)
      if (card.status !== 'learning') throw new Error('卡片学习安排已改变，请重新选一张。')
      if (card.revision !== revision) throw new Error('卡片已有新修改，请重新选一张。')
      const before = structuredClone(card)
      if (['again', 'hint', 'independent', 'remembered'].includes(study.action)) {
        Object.assign(card, scheduledCard(card, study.action as CardRating, this.now())); this.touch(card)
      }
      const labels = { viewed:'主动查看卡片，未判断掌握', started:'开始尝试', hinted:'查看部分提示', revealed:'查看解释', read:'轻量回顾，未判断掌握', skip:'本次换一张，未判断掌握', easy:'感觉轻松，未作为独立回忆认证', hard:'感觉有点难，下次降低任务要求', again:'自评：还没想起', hint:'自评：需要提示', independent:'自评：独立想起', remembered:'记住了' }
      this.event(card, 'study', labels[study.action], { before, study, schedulerVersion:study.selectorVersion })
    })
  }
  defer(id: string): LearningCard {
    return this.transaction(() => {
      const card = this.requireCard(id); const before = structuredClone(card)
      card.nextReviewAt = new Date(this.now().getTime() + 86_400_000).toISOString(); this.touch(card)
      this.event(card, 'deferred', '留到明天再学', { before }); return card
    })
  }
  undo(eventId: string): LearningCard {
    return this.transaction(() => {
      const event = this.data.events.find(item => item.id === eventId)
      if (!event?.before || event.undone || event.type !== 'ai-updated') throw new Error('这次更新不能撤销。')
      const card = this.requireCard(event.cardId)
      if (card.revision !== event.snapshot.revision) throw new Error('卡片已有后续修改，请在编辑中调整，避免覆盖新内容。')
      const revision = card.revision
      Object.assign(card, event.before, { revision }); this.touch(card); event.undone = true
      this.event(card, 'undone', '撤销了上一次 AI 更新', { source: event.source }); return card
    })
  }
  savePreferences(input: { interests: string; minutes: 3 | 8 | 15 }): void {
    const parsed = notebookSchema.pick({ interests: true, minutes: true }).parse(input)
    this.transaction(() => { this.data.interests = parsed.interests; this.data.minutes = parsed.minutes })
  }
  reset(): void {
    this.transaction(() => { this.data = empty() })
    rmSync(`${this.path}.bak`, { force: true })
  }
  captureWord(sessionId: string, title: string, turnIndex?: number, messageId?: string, originalSentence?: string): void {
    this.transaction(() => {
      const sourceKey = `${sessionId}:word:${normalized(title)}`
      if (this.data.events.some(event => event.sourceKey === sourceKey)) return
      const existing = this.data.cards.find(card => card.kind === 'word' && normalized(card.title) === normalized(title))
      const source = { sessionId, turnIndex, messageId }
      if (existing) {
        const before = structuredClone(existing)
        if (originalSentence && !existing.wordDetails?.originalSentence) {
          existing.wordDetails = { ...existing.wordDetails, originalSentence }; this.touch(existing)
        }
        this.event(existing, 'marked', '在这次对话中再次标记', { before, source, sourceKey, quote:originalSentence, actor: 'user' })
      }
      else this.add({ title, kind: 'word', source, wordDetails: originalSentence ? { originalSentence } : undefined }, this.now().toISOString(), sourceKey)
    })
  }
  enrichWords(resolve: (card: LearningCard, events: CardEvent[]) => Partial<LearningCard>): void {
    this.transaction(() => {
      for (const card of this.data.cards.filter(card => card.kind === 'word')) {
        const patch = resolve(structuredClone(card), this.data.events.filter(event => event.cardId === card.id))
        if (!Object.keys(patch).length) continue
        const before = structuredClone(card)
        Object.assign(card, patch); this.touch(card)
        this.event(card, 'edited', '补充单词释义与原句', { before })
      }
    })
  }
  cardsForPractice(ids: string[]): LearningCard[] {
    return [...new Set(ids)].map(id => structuredClone(this.requireCard(id)))
  }
  bindPractice(sessionId: string, cards: LearningCard[]): void {
    this.transaction(() => {
      if (!this.data.practices.some(item => item.sessionId === sessionId)) this.data.practices.push({ sessionId, cards: structuredClone(cards), applied: [] })
    })
  }
  reviewCards(sessionId: string): LearningCard[] {
    const practice = this.data.practices.find(item => item.sessionId === sessionId)
    return structuredClone(practice?.cards.filter(card => !practice.applied.includes(card.id)) ?? [])
  }
  interests(): string { return this.data.interests }

  applyAI(session: SessionArchiveDetail, input: CardAIUpdate[]): string[] {
    const updates = z.array(cardUpdateSchema).max(6).parse(input)
    return this.transaction(() => {
      const warnings: string[] = []
      const practice = this.data.practices.find(item => item.sessionId === session.id)
      if (!practice) return warnings
      const turns = learningTurns(session)
      const seen = new Set<string>()
      for (const update of updates) {
        if (seen.has(update.cardId)) throw new Error('卡片复盘包含重复项，请重试。')
        seen.add(update.cardId)
        if (practice.applied.includes(update.cardId)) continue
        const original = practice.cards.find(card => card.id === update.cardId)
        if (!original) throw new Error('卡片复盘包含本次未练习的卡片。')
        const card = this.requireCard(update.cardId)
        if (card.revision !== original.revision) { warnings.push(`「${card.title}」已有后续修改，本次 AI 更新未覆盖它。`); continue }
        const evidence = update.evidence
        const turn = evidence ? turns[evidence.turnIndex] : undefined
        if (!turn || !evidence || !turn.text.includes(evidence.quote) || (update.observation !== 'not-observed' && turn.speaker !== 'user')) {
          warnings.push(`「${card.title}」缺少有效原文依据，未自动更新。`); continue
        }
        const before = structuredClone(card)
        if (update.explanation) card.explanation = update.explanation
        if (update.example && !card.examplePinned) card.example = update.example
        card.question = update.question
        if (update.observation !== 'not-observed' && card.status === 'learning') Object.assign(card, scheduledCard(card, update.observation, this.now()))
        this.touch(card)
        this.event(card, 'ai-updated', `${update.observation === 'not-observed' ? '补充学习内容，未判断掌握' : update.observation === 'hint' ? 'AI 观察：需要提示' : 'AI 观察：独立表达'}。${update.reason}`, {
          before, source: { sessionId: session.id, turnIndex: evidence.turnIndex, messageId: turn?.messageId }, quote: evidence.quote
        })
        practice.applied.push(card.id)
      }
      return warnings
    })
  }

  /** Import each source mark once; repeated reconciliation never resets a learner's progress. */
  syncArchives(sessions: SessionArchiveDetail[], vocabulary: VocabularyItem[] = []): void {
    this.transaction(() => {
      const marks = new Map(this.data.events.filter(event => event.sourceKey).map(event => [event.sourceKey!, event]))
      const importMark = (key: string, input: CreateCardInput, at: string) => {
        const previous = marks.get(key)
        if (previous) {
          const card = this.requireCard(previous.cardId)
          // A later legacy review may supply a missing explanation; never overwrite edits.
          if (card.revision === 0 && !card.explanation && input.explanation) {
            const before = structuredClone(card); card.explanation = input.explanation
            if (!card.example) card.example = input.example ?? ''
            this.touch(card); this.event(card, 'edited', '原对话复盘补充了卡片解释', { before, source: input.source })
          }
          return
        }
        const existing = input.kind === 'word' ? this.data.cards.find(card => card.kind === 'word' && normalized(card.title) === normalized(input.title)) : undefined
        if (existing) this.event(existing, 'marked', '在这次对话中再次标记', { at, source: input.source, sourceKey: key })
        else {
          const added = this.add(input, at, key, 'inferred')
          const legacy = input.kind === 'word' ? vocabulary.find(item => normalized(item.term) === normalized(input.title)) : undefined
          if (legacy) {
            added.nextReviewAt = legacy.nextReviewAt
            added.explanation ||= legacy.meaning?.slice(0, 2000) ?? ''
            added.example ||= legacy.example?.slice(0, 1500) ?? ''
            if (legacy.lastReviewedAt) {
              added.intervalDays = Math.max(0, Math.min(180, Math.round((Date.parse(legacy.nextReviewAt) - Date.parse(legacy.lastReviewedAt)) / 86_400_000)))
              added.lastRating = legacy.familiarity === 'mastered' ? 'independent' : legacy.familiarity === 'learning' ? 'hint' : 'again'
            }
            this.data.events[this.data.events.length - 1].snapshot = structuredClone(added)
          }
        }
        marks.set(key, this.data.events[this.data.events.length - 1])
      }
      for (const session of sessions) {
        const turns = learningTurns(session)
        for (const word of session.favoriteWords) {
          const meaning = session.review?.vocabulary.find(item => normalized(item.term) === normalized(word))
          const turnIndex = turns.findIndex(turn => normalized(turn.text).includes(normalized(word)))
          importMark(`${session.id}:word:${normalized(word)}`, {
            title: word.slice(0, 500), kind: 'word', explanation: meaning?.meaning.slice(0, 2000), example: meaning?.example?.slice(0, 1500),
            source: { sessionId: session.id, turnIndex: turnIndex < 0 ? undefined : turnIndex, messageId: turns[turnIndex]?.messageId }
          }, session.startedAt)
        }
        for (const sentence of session.favoriteSentences ?? []) {
          const turnIndex = turns.findIndex(turn => normalized(turn.text) === normalized(sentence.text))
          importMark(`${session.id}:sentence:${sentence.sourceMessageId}`, {
            title: sentence.text.slice(0, 500), kind: 'expression',
            explanation: sentence.analysis ? `${sentence.analysis.translation}\n${sentence.analysis.structure}\n${sentence.analysis.reusablePattern}`.slice(0, 2000) : '',
            example: sentence.analysis?.examples[0]?.slice(0, 1500),
            status: sentence.learningStatus === 'mastered' ? 'reference' : 'learning',
            source: { sessionId: session.id, turnIndex: turnIndex < 0 ? undefined : turnIndex, messageId: turns[turnIndex]?.messageId }
          }, sentence.savedAt)
        }
      }
    })
  }
  view(sessions: SessionArchiveDetail[]): LearningNotebookView {
    const days = new Map<string, LearningNotebookView['days'][number]>()
    const day = (at: string) => {
      const date = localDateKey(at)
      if (!days.has(date)) days.set(date, { date, conversations: 0, marks: 0, reviews: 0 })
      return days.get(date)!
    }
    for (const session of sessions) {
      const turns = learningTurns(session)
      const dates = new Set(turns.map(turn => turn.calendar?.date ?? localDateKey(turn.receivedAt ?? session.startedAt)))
      for (const date of dates) day(`${date}T12:00:00`).conversations++
    }
    for (const event of this.data.events) {
      const at = event.calendar ? `${event.calendar.date}T12:00:00` : event.at
      if (event.type === 'created' || event.type === 'marked') day(at).marks++
      if (event.type === 'reviewed' || event.type === 'ai-updated' || (event.type === 'study' && ['read','again','hint','independent','remembered'].includes(event.study?.action ?? ''))) day(at).reviews++
    }
    return structuredClone({ cards: this.data.cards, events: this.data.events, days: [...days.values()], interests: this.data.interests, minutes: this.data.minutes,
      warnings: this.recovered ? ['卡片档案已从备份恢复，最近一次未备份的修改可能缺失。'] : [] })
  }
  day(date: string, sessions: SessionArchiveDetail[]): LearningDay {
    return structuredClone({ date,
      sessions: sessions.filter(session => learningTurns(session).some(turn => (turn.calendar?.date ?? localDateKey(turn.receivedAt ?? session.startedAt)) === date)).map(({ transcript: _transcript, review: _review, ...summary }) => summary),
      events: this.data.events.filter(event => (event.calendar?.date ?? localDateKey(event.at)) === date)
    })
  }
}
