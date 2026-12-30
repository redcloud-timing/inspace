import { AnnotatedText } from './AnnotatedText'
import { TrainerReview } from './TrainerReview'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { StudyPanel } from './StudyPanel'
import { ReviewCard } from './ReviewCard'
import type { SessionArchiveDetail } from '../shared/types'
import { learningTurns, localDateKey, type CardContent, type CardEvent, type CardPracticeRequest, type CreateCardInput, type LearningCard, type LearningDay, type LearningNotebookView } from '../shared/learning-notebook'
import { userFacingError } from '../shared/user-facing-error'
import './learning-notebook.css'

const kinds = { word: '单词', expression: '句子与表达', grammar: '语法', idea: '想法与知识' }
const statuses = { learning: '正在学', reference: '仅收藏', paused: '已暂停' }
const eventLabels = { created: '新重点', marked: '再次标记', edited: '编辑', reviewed: '复习', 'ai-updated': 'AI 更新', undone: '已撤销', deferred: '延期', study:'学习足迹' }
const dateLabel = (date: string) => new Date(date).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
const emptyContent: CardContent = { title: '', kind: 'word', goal: '', explanation: '', personal: '', example: '', examplePinned: false, question: '' }
const ErrorContext = createContext('')

function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const error = useContext(ErrorContext)
  useEffect(() => {
    const dialog = ref.current!
    if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', '')
    return () => { if (dialog.open && dialog.close) dialog.close() }
  }, [])
  return <dialog ref={ref} className={`lc-dialog ${wide ? 'lc-dialog-wide' : ''}`} aria-label={title} onCancel={event => { event.preventDefault(); onClose() }} onClick={event => { if (event.target === event.currentTarget) onClose() }}><div className="lc-dialog-inner"><header><h2>{title}</h2><button className="lc-icon-button" aria-label="关闭弹窗" onClick={onClose}>×</button></header>{error && <p className="lc-error" role="alert">{error}</p>}{children}</div></dialog>
}

function CardEditor({ card, initial, onSave, onClose }: { card?: LearningCard; initial?: CreateCardInput; onSave: (content: CardContent & { status: LearningCard['status'] }) => Promise<void>; onClose: () => void }) {
  const [form, setForm] = useState({ ...emptyContent, ...initial, ...card, status: card?.status ?? initial?.status ?? 'learning' })
  const [error, setError] = useState(''); const [saving, setSaving] = useState(false)
  const wordField = (key: keyof NonNullable<CardContent['wordDetails']>, value: string) => setForm(current => ({ ...current, wordDetails: { ...current.wordDetails, [key]: value } }))
  const field = (key: keyof CardContent, value: string | boolean) => setForm(current => ({ ...current, [key]: value }))
  return <Dialog title={card ? '编辑重点卡片' : '留下一张重点卡片'} onClose={() => { if (!saving) onClose() }}><form className="lc-editor" onSubmit={event => { event.preventDefault(); setSaving(true); setError(''); void onSave(form).catch(reason => setError(userFacingError(reason))).finally(() => setSaving(false)) }}>
    {error && <p className="lc-error" role="alert">{error}</p>}
    <label>重点内容<textarea aria-label="重点内容" autoFocus required maxLength={500} value={form.title} onChange={event => field('title', event.target.value)} placeholder="一个词、一句话，或一个想弄懂的问题"/></label>
    <div className="lc-fields"><label>类型<select aria-label="类型" value={form.kind} onChange={event => field('kind', event.target.value)}>{Object.entries(kinds).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><label>学习安排<select aria-label="学习安排" value={form.status} onChange={event => setForm(current => ({ ...current, status: event.target.value as LearningCard['status'] }))}>{Object.entries(statuses).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label></div>
    <label>{form.kind === 'word' ? '中文释义' : '解释'}<textarea aria-label="帮助理解的解释" maxLength={2000} value={form.explanation} onChange={event => field('explanation', event.target.value)}/></label>
    <label>我的批注<textarea aria-label="我的批注" maxLength={2000} value={form.annotation ?? ''} onChange={event => field('annotation', event.target.value)}/></label>
    {form.kind === 'word' && <>
      <div className="lc-fields"><label>音标<input aria-label="音标" maxLength={200} value={form.wordDetails?.phonetic ?? ''} onChange={event => wordField('phonetic', event.target.value)}/></label><label>词性<input aria-label="词性" maxLength={100} value={form.wordDetails?.partOfSpeech ?? ''} onChange={event => wordField('partOfSpeech', event.target.value)}/></label></div>
      <label>英文释义<textarea aria-label="英文释义" maxLength={2000} value={form.wordDetails?.englishDefinition ?? ''} onChange={event => { wordField('englishDefinition', event.target.value); wordField('definitionSource', '自己编辑') }}/></label>
      <label>收藏原句<textarea aria-label="收藏原句" maxLength={10000} value={form.wordDetails?.originalSentence ?? ''} onChange={event => wordField('originalSentence', event.target.value)}/></label>
      <label>原句翻译<textarea aria-label="原句翻译" maxLength={2000} value={form.wordDetails?.sentenceTranslation ?? ''} onChange={event => wordField('sentenceTranslation', event.target.value)}/></label>
    </>}
    {form.kind !== 'word' && form.wordDetails?.originalSentence && <label>收藏原句<textarea aria-label="收藏原句" maxLength={10000} value={form.wordDetails.originalSentence} onChange={event => wordField('originalSentence', event.target.value)}/></label>}
    <details><summary>更多内容</summary><label>我想学会什么<input aria-label="我想学会什么" maxLength={800} value={form.goal} onChange={event => field('goal', event.target.value)}/></label><label>和我的生活有什么关系<textarea aria-label="和我的生活有什么关系" maxLength={1500} value={form.personal} onChange={event => field('personal', event.target.value)}/></label><label>例句<textarea aria-label="值得留下的例句" maxLength={1500} value={form.example} onChange={event => field('example', event.target.value)}/></label><label className="lc-check"><input type="checkbox" checked={form.examplePinned} onChange={event => field('examplePinned', event.target.checked)}/>固定例句</label><label>留给下一次的问题<textarea aria-label="留给下一次的问题" maxLength={800} value={form.question} onChange={event => field('question', event.target.value)}/></label></details>
    {initial?.source && <small>来源对话会和卡片一起保留，方便回到当时。</small>}<footer><button type="button" className="lc-secondary" disabled={saving} onClick={onClose}>取消</button><button className="lc-primary" disabled={saving || !form.title.trim()}>{saving ? '保存中…' : '保存卡片'}</button></footer>
  </form></Dialog>
}

export function LearningCenter({ onPracticeCards, onOpenMaterial, onOpenBook, onStudySettings, pendingReviewId }: { onPracticeCards: (request: CardPracticeRequest) => void | Promise<void>; onOpenBook?: (source: import('../shared/books').BookSource) => void; onOpenMaterial?: (id: string, sentenceId?: string) => void; onStudySettings?:()=>void; pendingReviewId?: string }) {
  const [view, setView] = useState<LearningNotebookView>()
  const [selectedDate, setSelectedDate] = useState(() => localDateKey(new Date()))
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [day, setDay] = useState<LearningDay>()
  const [tab, setTab] = useState<'calendar' | 'cards'>('calendar')
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true)
  const [detail, setDetail] = useState<SessionArchiveDetail>(); const [focusTurn, setFocusTurn] = useState<number>()
  const [cardId, setCardId] = useState<string>(); const [editor, setEditor] = useState<{ card?: LearningCard; initial?: CreateCardInput }>()
  const [query, setQuery] = useState(''); const [filter, setFilter] = useState('all')
  const [preferencesOpen, setPreferencesOpen] = useState(false); const [interests, setInterests] = useState('')
  const [historySnapshot, setHistorySnapshot] = useState<CardEvent>()
  const sequence = useRef(0); const detailSequence = useRef(0); const working = useRef(false); const initialized = useRef(false)
  const reload = async () => {
    const current = ++sequence.current; setLoading(true)
    try {
      const [next, nextDay] = await Promise.all([window.speaksub.getLearningNotebook(), window.speaksub.getLearningDay(selectedDate)])
      if (current !== sequence.current) return
      setView(next); setDay(nextDay)
      if (!initialized.current) { setInterests(next.interests); initialized.current = true }
    } catch (reason) { if (current === sequence.current) setError(userFacingError(reason, '无法加载学习记录。')) }
    finally { if (current === sequence.current) setLoading(false) }
  }
  useEffect(() => { void reload(); return () => { sequence.current++; detailSequence.current++ } }, [selectedDate])
  useEffect(() => window.speaksub.onPracticeReviewed?.(update => {
    if (!update.review) return
    void reload()
    if (detail?.id !== update.sessionId) return
    const current = ++detailSequence.current
    void window.speaksub.getSessionDetail(update.sessionId).then(next => {
      if (current === detailSequence.current) setDetail(next)
    }).catch(() => undefined)
  }), [selectedDate, detail?.id])
  const action = async (work: () => Promise<unknown>, message?: string) => {
    if (working.current) return
    working.current = true; setBusy(true); setError('')
    try { await work(); if (message) setNotice(message); await reload() } catch (reason) { setError(userFacingError(reason)) }
    finally { working.current = false; setBusy(false) }
  }
  const openSession = async (id: string, turnIndex?: number, messageId?: string) => {
    const current = ++detailSequence.current; setError('')
    try { const next = await window.speaksub.getSessionDetail(id); if (current !== detailSequence.current) return; setDetail(next); setFocusTurn(messageId ? learningTurns(next).findIndex(turn => turn.messageId === messageId) : turnIndex); setCardId(undefined); setHistorySnapshot(undefined) }
    catch (reason) { if (current === detailSequence.current) setError(userFacingError(reason)) }
  }
  useEffect(() => { if (detail && focusTurn !== undefined) document.getElementById(`lc-turn-${focusTurn}`)?.scrollIntoView?.({ block: 'center' }) }, [detail, focusTurn])
  const today = localDateKey(new Date())
  const card = view?.cards.find(item => item.id === cardId)
  useEffect(()=>{if(card&&window.speaksub.study?.peek)void window.speaksub.study.peek(card.id).catch(()=>undefined)},[card?.id])
  const shownCards = (view?.cards ?? []).filter(item => (filter === 'all' || item.status === filter) && `${item.title} ${item.explanation} ${item.personal}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const first = new Date(month.getFullYear(), month.getMonth(), 1), offset = (first.getDay() + 6) % 7, days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset)
  const cells = Array.from({ length: Math.ceil((offset + days) / 7) * 7 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index))
  const chooseDate = (date: string) => { setSelectedDate(date); setTab('calendar') }
  const shiftMonth = (direction: number) => setMonth(current => new Date(current.getFullYear(), current.getMonth() + direction, 1))
  const practice = async (ids: string[]) => { setError(''); try { await onPracticeCards({ cardIds: ids, minutes:8, theme:'' }) } catch (reason) { setError(userFacingError(reason)) } }
  const tile = (item: LearningCard) => <button key={item.id} className={`lc-card lc-kind-${item.kind}`} onClick={() => setCardId(item.id)}><span className="lc-tag">{kinds[item.kind]}</span><strong>{item.title}</strong><p>{item.personal || item.goal || '从一次好奇开始，慢慢变成自己的表达。'}</p><footer><span>{statuses[item.status]}</span><span>{item.status === 'learning' ? item.nextReviewAt <= new Date().toISOString() ? '可以再练一次 ↗' : `${dateLabel(item.nextReviewAt)} 再见` : '打开看看 ↗'}</span></footer></button>


  return <ErrorContext.Provider value={error}><section className="lc-root">
    <header className="lc-heading"><h1>学习中心</h1><button className="lc-secondary" onClick={() => setEditor({})}>＋ 记一个重点</button></header>
    {error && <div className="lc-error" role="alert">{error}<button onClick={() => { setError(''); void reload() }}>重新加载</button></div>}{notice && <div className="lc-notice" role="status">{notice}<button aria-label="关闭通知" onClick={() => setNotice('')}>×</button></div>}{view?.warnings.map(warning => <p className="lc-error" key={warning}>{warning}</p>)}
    <div className="lc-topline"><nav aria-label="学习中心视图"><button aria-pressed={tab === 'calendar'} onClick={() => setTab('calendar')}>学习日历</button><button aria-pressed={tab === 'cards'} onClick={() => setTab('cards')}>我的卡片 <span>{view?.cards.length ?? 0}</span></button></nav><button className="lc-text-button" onClick={() => setPreferencesOpen(true)}>我的生活话题 ↗</button></div>
    {tab === 'calendar' ? <div className="lc-calendar-layout"><StudyPanel onPractice={onPracticeCards} onChanged={reload} onSettings={onStudySettings}/><section className="lc-calendar" aria-label="学习日历"><header><div><h2>{month.getFullYear()} 年 {month.getMonth() + 1} 月</h2></div><div className="lc-month-controls"><button aria-label="上个月" onClick={() => shiftMonth(-1)}>‹</button><button onClick={() => { setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1)); chooseDate(today) }}>今天</button><button aria-label="下个月" onClick={() => shiftMonth(1)}>›</button></div></header>
      <div className="lc-weekdays">{['一', '二', '三', '四', '五', '六', '日'].map(day => <span key={day}>{day}</span>)}</div><div className="lc-dates">{cells.map(date => {
        const key = localDateKey(date); const activity = view?.days.find(day => day.date === key); const count = (activity?.conversations ?? 0) + (activity?.marks ?? 0) + (activity?.reviews ?? 0)
        return <button key={key} aria-label={`${key}${count ? '，有学习记录' : '，无学习记录'}`} aria-pressed={selectedDate === key} className={`${date.getMonth() !== month.getMonth() ? 'outside' : ''} ${key === today ? 'today' : ''} ${count ? 'studied' : ''}`} onClick={() => chooseDate(key)}><span>{date.getDate()}</span><div className="lc-date-dots">{Boolean(activity?.conversations) && <i className="conversation"/>}{Boolean(activity?.marks) && <i className="mark"/>}{Boolean(activity?.reviews) && <i className="review"/>}</div></button>
      })}</div><footer className="lc-legend"><span><i className="conversation"/>对话</span><span><i className="mark"/>重点</span><span><i className="review"/>复习与更新</span></footer></section>
      </div> : <section className="lc-library"><div className="lc-library-tools"><input aria-label="搜索重点卡片" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索重点、解释或生活联系…"/><select aria-label="筛选卡片状态" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">全部卡片</option>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>{shownCards.length ? <div className="lc-card-grid">{shownCards.map(tile)}</div> : <div className="lc-empty"><strong>这里还没有匹配的卡片</strong><p>一个想弄懂的词，一句想学会的表达，都可以成为起点。</p><button className="lc-secondary" onClick={() => setEditor({})}>记下第一个重点</button></div>}</section>}
    {tab === 'calendar' && <section className="lc-day" aria-busy={loading}><header><div><span className="lc-eyebrow">回到这一天</span><h2>{dateLabel(`${selectedDate}T12:00:00`)}{selectedDate === today ? ' · 今天' : ''}</h2></div><span>{day?.date === selectedDate ? `${day.sessions.length} 场对话 · ${day.events.filter(event => event.type === 'created' || event.type === 'marked').length} 个重点` : ''}</span></header>{loading ? <p className="lc-empty">正在找回这一天的记录…</p> : day && <div className="lc-day-columns"><div><h3>聊过的内容</h3>{day.sessions.length ? day.sessions.map(session => <button className="lc-session-row" key={session.id} onClick={() => void openSession(session.id)}><small>{new Date(session.startedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} · {session.mode === 'voice' ? '语音' : '文字'}{session.status === 'interrupted' ? ' · 未完成' : ''}</small><strong>{session.topic}</strong><p>{session.summary || '查看对话文字，找回当时聊过的内容。'}</p><span>打开文字记录 →</span></button>) : <p className="lc-empty">这天没有记录到对话。</p>}</div><div><h3>重点与学习足迹</h3>{day.events.length ? <div className="lc-day-events">{day.events.map(event => <button key={event.id} onClick={() => setHistorySnapshot(event)}><span className="lc-event-kind">{eventLabels[event.type]}</span><strong>{event.snapshot.title}</strong><small>{event.note}</small></button>)}</div> : <p className="lc-empty">这天没有标记或复习卡片。</p>}</div></div>}</section>}
    {onOpenMaterial && <TrainerReview date={selectedDate} onOpen={onOpenMaterial}/>}
    {card && <Dialog title="卡片" onClose={() => setCardId(undefined)}><div className="lc-card-detail">{card.bookSource && <button className="lc-text-button" onClick={() => onOpenBook?.(card.bookSource!)}>返回原句 · {card.bookSource.title}</button>}<ReviewCard card={card} disabled={busy} aiLabel="与 AI 深入学习" onAI={() => void practice([card.id])} onNext={card.status === 'learning' ? () => void action(async () => {
      await window.speaksub.reviewLearningCard(card.id, 'remembered')
      const next = await window.speaksub.study.start(); await window.speaksub.study.end(next.runId); setCardId(next.card?.id)
    }) : undefined}/>
      <div className="lc-detail-actions"><button className="lc-secondary" onClick={() => { setEditor({ card }); setCardId(undefined) }}>编辑卡片</button>{card.status === 'learning' && <button className="lc-text-button" disabled={busy} onClick={() => void action(() => window.speaksub.deferLearningCard(card.id))}>明天再学</button>}</div>
      {(card.goal || card.personal || card.question) && <details className="lc-card-context"><summary>学习目标与生活联系</summary>{card.goal && <section><h4>我想学会什么</h4><p>{card.goal}</p></section>}{card.personal && <section><h4>和我的生活有关</h4><p>{card.personal}</p></section>}{card.question && <section><h4>留给下一次的问题</h4><p>{card.question}</p></section>}</details>}
      <details className="lc-history"><summary>卡片的成长记录</summary>{(view?.events ?? []).filter(event => event.cardId === card.id).slice().reverse().map(event => <article key={event.id}><small>{new Date(event.at).toLocaleString('zh-CN')} · {eventLabels[event.type]}</small><p>{event.note}</p>{event.materialSource && <><blockquote>{event.materialSource.quote}</blockquote><small>来自：{event.materialSource.title}</small><button className="lc-text-button" onClick={() => onOpenMaterial?.(event.materialSource!.materialId, event.materialSource!.sentenceId)}>回到原声句子</button></>}{event.quote && <blockquote>{event.quote}</blockquote>}<div>{event.source && <button className="lc-text-button" onClick={() => void openSession(event.source!.sessionId, event.source!.turnIndex, event.source!.messageId)}>回到原对话</button>}<button className="lc-text-button" onClick={() => { setCardId(undefined); setHistorySnapshot(event) }}>查看当时的卡片</button>{event.type === 'ai-updated' && !event.undone && event.snapshot.revision === card.revision && <button className="lc-text-button" disabled={busy} onClick={() => void action(() => window.speaksub.undoLearningCardUpdate(event.id), '已撤销这次 AI 更新。')}>撤销这次更新</button>}</div></article>)}</details>
    </div></Dialog>}
    {historySnapshot && <Dialog title="那时的重点" onClose={() => setHistorySnapshot(undefined)}><div className="lc-card-detail"><small>{new Date(historySnapshot.at).toLocaleString('zh-CN')} · {eventLabels[historySnapshot.type]}</small><h3>{historySnapshot.snapshot.title}</h3><p>{historySnapshot.note}</p>{historySnapshot.materialSource && <button className="lc-text-button" onClick={() => onOpenMaterial?.(historySnapshot.materialSource!.materialId, historySnapshot.materialSource!.sentenceId)}>回到原声句子</button>}<p>{historySnapshot.snapshot.explanation || historySnapshot.snapshot.goal}</p>{historySnapshot.snapshot.personal && <p>{historySnapshot.snapshot.personal}</p>}{historySnapshot.snapshot.example && <blockquote>{historySnapshot.snapshot.example}</blockquote>}{historySnapshot.before && <details><summary>查看更新前的内容</summary><p>{historySnapshot.before.explanation}</p><blockquote>{historySnapshot.before.example}</blockquote></details>}<div className="lc-detail-actions"><button className="lc-primary" onClick={() => { setCardId(historySnapshot.cardId); setHistorySnapshot(undefined) }}>打开卡片最新版</button>{historySnapshot.source && <button className="lc-secondary" onClick={() => void openSession(historySnapshot.source!.sessionId, historySnapshot.source!.turnIndex, historySnapshot.source!.messageId)}>回到原对话</button>}</div></div></Dialog>}
    {editor && <CardEditor card={editor.card} initial={editor.initial} onClose={() => setEditor(undefined)} onSave={async content => { const saved = editor.card ? await window.speaksub.editLearningCard(editor.card.id, { ...content, revision: editor.card.revision }) : await window.speaksub.createLearningCard({ ...content, goal: content.goal || `在自己的生活中使用「${content.title}」`, source: editor.initial?.source }); setEditor(undefined); await reload(); setCardId(saved.id); setNotice('已保存') }}/>}
    {detail && <Dialog title="对话文字记录" wide onClose={() => { detailSequence.current++; setDetail(undefined) }}><div className="lc-session-detail"><div className="lc-session-heading"><div><small>{new Date(detail.startedAt).toLocaleString('zh-CN')} · {detail.status === 'interrupted' ? '未完成' : '已结束'}</small><h3>{detail.topic}</h3>{detail.trainerContext && <button className="lc-text-button" onClick={() => onOpenMaterial?.(detail.trainerContext!.materialId, detail.trainerContext!.sentenceId)}>回到视频学习 · 第 {detail.trainerContext.index + 1} 句</button>}</div>{detail.status === 'completed' && <button className="lc-secondary" disabled={busy || Boolean(pendingReviewId)} onClick={() => void action(async () => { const next = await window.speaksub.regenerateSessionReview(detail.id); setDetail(next) }, '复盘已更新；有依据的卡片更新已保存。')}>{detail.id === pendingReviewId ? '正在生成复盘…' : busy ? '正在处理…' : detail.review ? '重新生成复盘' : '生成复盘'}</button>}</div>{detail.review && <div className="lc-session-summary"><p>{detail.review.summary}</p>{detail.review.nextPractice && <small>下一次：{detail.review.nextPractice}</small>}</div>}<p className="lc-help">选中原文中的词句再点“记为重点”，或直接收藏整句。类型可选单词、表达、语法或想法。</p>
      <div className="lc-transcript">{learningTurns(detail).map((turn, index) => <article key={index} id={`lc-turn-${index}`} className={`${turn.speaker} ${focusTurn === index ? 'highlight' : ''}`}><header><b>{turn.speaker === 'user' ? '我' : '陪练'}</b><small>{turn.receivedAt ? new Date(turn.receivedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : ''}</small></header><p id={`lc-text-${index}`}><AnnotatedText text={turn.text} source={{ type: 'session', sessionId: detail.id, messageId: turn.messageId ?? '' }} disabled={busy}/></p>{turn.trainerContext && <button className="lc-text-button" onClick={() => onOpenMaterial?.(turn.trainerContext!.materialId, turn.trainerContext!.sentenceId)}>回到讨论的第 {turn.trainerContext.index + 1} 句</button>}<button className="lc-text-button" onClick={() => { const selection = window.getSelection(); const node = document.getElementById(`lc-text-${index}`); const selected = selection?.anchorNode && node?.contains(selection.anchorNode) ? selection.toString().trim() : ''; setEditor({ initial: { title: (selected || turn.text).slice(0, 500), kind: selected && !/\s/.test(selected) ? 'word' : 'expression', source: { sessionId: detail.id, turnIndex: index, messageId: turn.messageId } } }); setDetail(undefined) }}>＋ 记为重点</button></article>)}{!learningTurns(detail).length && <p className="lc-empty">没有捕获到对话文字，启动提示词不会当作学习内容。</p>}</div>
      {detail.review?.issues.length ? <details className="lc-corrections"><summary>本次表达建议 · {detail.review.issues.length}</summary>{detail.review.issues.map((issue, index) => <article key={index}><p>{issue.original}</p><strong>{issue.improved}</strong><p>{issue.reason}</p><button className="lc-text-button" onClick={() => { setEditor({ initial: { title: issue.improved.slice(0, 500), kind: 'grammar', explanation: issue.reason.slice(0, 2000), source: { sessionId: detail.id } } }); setDetail(undefined) }}>记成语法卡片</button></article>)}</details> : null}
    </div></Dialog>}
    {preferencesOpen && <Dialog title="我的生活话题" onClose={() => setPreferencesOpen(false)}><form className="lc-editor" onSubmit={event => { event.preventDefault(); void action(async () => { await window.speaksub.saveLearningPreferences({ interests, minutes:view?.minutes??8 }); setPreferencesOpen(false) }, '生活话题已保存，之后的卡片陪练会参考它。') }}><p>写下你愿意聊的兴趣、日常或计划。可以随时修改或清空，AI 不会自动把角色扮演写到这里。</p><label>我愿意聊的话题<textarea aria-label="我愿意聊的话题" autoFocus maxLength={2000} value={interests} onChange={event => setInterests(event.target.value)} placeholder="例如：爵士乐、自己做饭、工作中的小事、周末散步"/></label><button className="lc-primary" disabled={busy}>保存话题</button></form></Dialog>}

  </section></ErrorContext.Provider>
}
