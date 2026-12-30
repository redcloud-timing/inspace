import { AnnotatedText } from './AnnotatedText'
import { BookReader } from './BookReader'
import type { BookPosition, BookSource } from '../shared/books'
import { VideoTrainer } from './VideoTrainer'
import { SubtitleAppearance } from './SubtitleAppearance'
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { AutomationStatus, ConnectionState, MicrophoneGateState, PracticeEndResult, PracticeLifecycle, PracticeSession, SubtitlePreferences, TranscriptEvent } from '../shared/types'
import type { CardPracticeRequest } from '../shared/learning-notebook'
import { defaultSubtitlePreferences } from '../shared/defaults'
import { coachingOptions, coachingSummary, defaultPracticePreferences, type CoachingPreferences, type PracticePreferences } from '../shared/practice-options'
import { mergeTranscriptEvent } from '../shared/transcript'
import { LearningCenter } from './LearningCenter'
import { MethodologyLibrary } from './MethodologyLibrary'
import { PromptSettings } from './PromptSettings'
import { StudySelectorSettings } from './StudySelectorSettings'
import { LearningTransfer } from './LearningTransfer'
import { userFacingError } from '../shared/user-facing-error'
import { annotationWords } from '../shared/text-annotation'
import { DictionaryPopover, readSelectedSelection } from './DictionaryPopover'
import { DictionarySettings } from './DictionarySettings'
import './practice.css'

const wordmark = new URL('./assets/app-icon-transparent.png', import.meta.url).href
const initialConnection: ConnectionState = { ready: false, pageVisible: false, activeProvider: 'chatgpt-web', providers: { 'chatgpt-web': false } }
const errorText = userFacingError

function ClickableTranscriptText({ text, onWord }: { text: string; onWord: (word: string) => void }) {
  const words = annotationWords(text)
  const parts: Array<{ key: string; text: string; word?: boolean }> = []
  let cursor = 0
  words.forEach((word, index) => {
    if (word.start > cursor) parts.push({ key: `gap-${index}`, text: text.slice(cursor, word.start) })
    parts.push({ key: `word-${index}`, text: word.text, word: true })
    cursor = word.end
  })
  if (cursor < text.length) parts.push({ key: 'gap-end', text: text.slice(cursor) })
  return <>{parts.map(part => part.word
    ? <button type="button" key={part.key} className="dict-inline-word sh-dict-word" onClick={() => onWord(part.text)}>{part.text}</button>
    : <span key={part.key}>{part.text}</span>)}</>
}

export function App() {
  const [tab, setTab] = useState<'practice' | 'trainer' | 'books' | 'learning' | 'methods' | 'settings'>('practice')
  const [bookInitial, setBookInitial] = useState<BookSource>()
  const [trainerInitial, setTrainerInitial] = useState<{ materialId: string; sentenceId?: string }>()
  const [preferences, setPreferences] = useState<PracticePreferences>(defaultPracticePreferences)
  const [loaded, setLoaded] = useState(false)
  const [connection, setConnection] = useState(initialConnection)
  const [session, setSession] = useState<PracticeSession>()
  const [lifecycle, setLifecycle] = useState<PracticeLifecycle>('idle')
  const [events, setEvents] = useState<TranscriptEvent[]>([])
  const [subtitle, setSubtitle] = useState(defaultSubtitlePreferences)
  const [microphone, setMicrophone] = useState<MicrophoneGateState>({ active: false, available: false, shortcut: 'F8' })
  const [automation, setAutomation] = useState<AutomationStatus>({ phase: 'idle', message: '' })
  const [result, setResult] = useState<PracticeEndResult>()
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [archive, setArchive] = useState('')
  const [shortcut, setShortcut] = useState('')
  const [coachingOpen, setCoachingOpen] = useState(false)
  const [pendingCards, setPendingCards] = useState<CardPracticeRequest>()
  const [transferring, setTransferring] = useState(false)
  const [lookup, setLookup] = useState<{ query: string; context: string; messageId?: string; instance: number }>()
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const actionPending = useRef(false)
  const busy = lifecycle === 'starting' || lifecycle === 'ending'
  const locked = busy || Boolean(session) || transferring
  const run = async (action: () => Promise<unknown>) => { setError(''); try { await action() } catch (e) { setError(errorText(e)) } }
  const preferenceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const savePreferences = (next: PracticePreferences) => {
    clearTimeout(preferenceTimer.current)
    saving.current = saving.current.catch(() => undefined).then(() => window.speaksub.savePracticePreferences(next))
    return saving.current
  }
  const navigate = async (next: typeof tab) => {
    try {
      if (tab === 'settings' && next !== 'settings' && loaded && !transferring) await savePreferences(preferences)
      if (next === 'books') setBookInitial(undefined)
      if (next === 'trainer') setTrainerInitial(undefined)
      setTab(next)
    } catch (e) { setError(errorText(e)) }
  }

  useEffect(() => {
    let disposed = false
    let stateSequence = 0
    Promise.all([window.speaksub.getState(), window.speaksub.getPracticePreferences(), window.speaksub.getArchiveDirectory()]).then(([state, saved, directory]) => {
      if (disposed) return
      setPreferences(saved); setArchive(directory); setConnection(state.connection); setSession(state.session)
      if (state.session?.trainerContext) { setTrainerInitial({ materialId: state.session.trainerContext.materialId, sentenceId: state.session.trainerContext.sentenceId }); setTab('trainer') }
      setLifecycle(state.lifecycle); setEvents(state.events); setSubtitle(state.settings); setMicrophone(state.microphone); setShortcut(state.microphone.shortcut); setLoaded(true)
    }).catch(e => { if (!disposed) setError(errorText(e)) })
    const off = [window.speaksub.onConnectionState(setConnection), window.speaksub.onSubtitleSettings(setSubtitle), window.speaksub.onMicrophoneGateState(setMicrophone), window.speaksub.onTranscript(event => setEvents(current => mergeTranscriptEvent(current, event))), window.speaksub.onAutomationStatus(status => {
      setAutomation(status)
      const sequence = ++stateSequence
      void window.speaksub.getState().then(state => { if (!disposed && sequence === stateSequence) { setSession(state.session); setLifecycle(state.lifecycle) } }).catch(e => { if (!disposed) setError(errorText(e)) })
    }), window.speaksub.onPracticeEnded(value => { stateSequence++; setResult(value); setSession(undefined); setLifecycle('idle'); if (value.error) setError(value.error) })]
    if (window.speaksub.onPracticeReviewed) off.push(window.speaksub.onPracticeReviewed(update => {
      setResult(current => current?.session.id === update.sessionId
        ? { ...current, reviewPending: false, review: update.review, error: update.error ?? current.error } : current)
      if (update.error) setError(errorText(update.error))
    }))
    if (window.speaksub.companion) off.push(window.speaksub.companion.onState(() => { const sequence = ++stateSequence; void window.speaksub.getState().then(state => { if (!disposed && sequence === stateSequence) { setSession(state.session); setLifecycle(state.lifecycle) } }).catch(() => undefined) }))
    return () => { disposed = true; off.forEach(fn => fn()) }
  }, [])
  useEffect(() => {
    if (!loaded || transferring) return
    preferenceTimer.current = setTimeout(() => {
      void savePreferences(preferences).catch(e => setError(errorText(e)))
    }, 350)
    return () => clearTimeout(preferenceTimer.current)
  }, [preferences, loaded, transferring])
  const start = async (activity: PracticePreferences['activity'], cards?: CardPracticeRequest) => {
    if (actionPending.current || locked || !loaded) return
    if (result?.reviewPending) { setError('ChatGPT 正在生成上一场复盘，完成后可以开始新的 AI 对话。'); return }
    if (cards) setPendingCards(cards)
    if (!connection.ready) { await run(async () => setConnection(await window.speaksub.showConnectionPage())); return }
    if (!cards && activity === 'custom' && !preferences.content.trim()) { setError('写下想聊的内容，或粘贴一段材料，就可以开始。'); return }
    actionPending.current = true; setError(''); setResult(undefined); setLifecycle('starting'); setEvents([])
    const next = { ...preferences, activity }; setPreferences(next)
    try { await saving.current.catch(() => undefined); const started = cards ? await window.speaksub.startPractice(next, cards) : await window.speaksub.startPractice(next); setPendingCards(undefined); setSession(started.session); setLifecycle('active'); if (started.warning) setError(started.warning) }
    catch (e) { setLifecycle('idle'); setError(errorText(e)) }
    finally { actionPending.current = false }
  }
  const startBook = async (at: BookPosition, question?: string, context = false) => {
    if (actionPending.current || locked) throw new Error('请先结束当前对话。')
    if (result?.reviewPending) throw new Error('请等待上一场复盘完成。')
    actionPending.current = true
    setLifecycle('starting')
    setEvents([])
    setError('')
    setResult(undefined)
    try {
      const started = question === undefined ? await window.speaksub.books.startVoice(at) :
        await window.speaksub.books.discuss(at, question, context)
      setSession(started.session)
      setLifecycle('active')
      if (started.warning) setError(started.warning)
    } catch (e) {
      setSession(undefined)
      setLifecycle('idle')
      throw e
    } finally { actionPending.current = false }
  }
  const end = async () => {
    if (actionPending.current || !session) return
    actionPending.current = true; setLifecycle('ending'); setError('')
    try { const ended = await window.speaksub.endPractice(); setResult(current => current?.session.id === ended.session.id ? current : ended); setSession(undefined); setLifecycle('idle'); if (ended.error) setError(ended.error) }
    catch (e) { setError(errorText(e)); setLifecycle('active') }
    finally { actionPending.current = false }
  }
  const send = async () => {
    if (!message.trim() || sending) return
    const outgoing = message.trim(); setSending(true); setMessage('')
    try { await window.speaksub.sendPracticeMessage(outgoing) } catch (e) { setMessage(current => current || outgoing); setError(errorText(e)) } finally { setSending(false) }
  }
  const login = async (importBrowser = false) => {
    if (connecting) return
    setConnecting(true)
    await run(async () => { setConnection(importBrowser ? await window.speaksub.importWebConnectionLogin() : await window.speaksub.completeConnection()) })
    setConnecting(false)
  }
  const practiceCards = async (cards: CardPracticeRequest) => { setTab('practice'); await start('daily', cards) }
  const updateSubtitle = (value: Partial<SubtitlePreferences>) => run(async () => setSubtitle(await window.speaksub.updateSubtitle(value)))
  const lookupTranscriptSelection = (event: ReactMouseEvent<HTMLDivElement>) => {
    const container = event.currentTarget
    window.setTimeout(() => {
      const selected = readSelectedSelection(container, 'article[data-message-id] p')
      if (!selected || selected.text.length > 120) return
      const messageId = selected.unit.closest<HTMLElement>('article')?.dataset.messageId
      const source = events.find(item => item.sourceMessageId === messageId)
      if (!source) return
      setLookup(current => ({ query: selected.text, context: source.text, messageId, instance: (current?.instance ?? 0) + 1 }))
      window.getSelection()?.removeAllRanges()
    }, 0)
  }

  return <div className="sh-app">
    <header className="sh-titlebar"><div className="sh-wordmark"><img src={wordmark} alt="inspace" /><span>口语练习室</span></div><div className="sh-window-controls"><button aria-label="最小化" onClick={() => void window.speaksub.minimizeWindow()}>—</button><button aria-label="最大化或还原" onClick={() => void window.speaksub.toggleMaximizeWindow()}>□</button><button aria-label="关闭窗口" onClick={() => void window.speaksub.closeWindow()}>×</button></div></header>
    {connection.pageVisible && <aside className="sh-connection-panel">
      <button className="sh-link" onClick={() => void run(async () => setConnection(await window.speaksub.hideConnectionPage()))}>← 返回练习室</button>
      <span className="sh-eyebrow">连接你的陪练</span><h1>登录 ChatGPT</h1><p>在右侧网页中完成登录，再点击下方按钮。登录状态会保存在这台电脑上。</p>
      <button className="sh-primary" disabled={connecting || locked} onClick={() => void login()}>{connecting ? '正在确认…' : '我已登录，回到练习'}</button>
      <button className="sh-secondary" disabled={connecting || locked} onClick={() => void login(true)}>使用浏览器完成登录</button>
      <button className="sh-link" disabled={connecting || locked} onClick={() => void run(() => window.speaksub.reloadWebConnectionPage())}>页面未加载？刷新一下</button>
      {tab === 'books' && lifecycle === 'starting' && <button className="sh-secondary" onClick={() => void run(() => window.speaksub.cancelPracticeStart())}>取消启动讨论</button>}
      {error && <p className="sh-error" role="alert">{error}</p>}{session && <p>练习正在进行，可以在右侧继续对话。返回练习室可查看字幕和结束练习。</p>}
    </aside>}<div className="sh-layout" hidden={connection.pageVisible}>
      <aside className="sh-sidebar"><div className="sh-sidebar-intro">一点点开口，<br/>一点点进步。</div><nav aria-label="主导航">
        <button className={tab === 'practice' ? 'selected' : ''} disabled={Boolean(session?.trainerContext) || tab === 'books' && locked} onClick={() => void navigate('practice')}><span aria-hidden="true">◉</span>AI 对话</button><button className={tab === 'trainer' ? 'selected' : ''} disabled={locked && !session?.trainerContext} onClick={() => void navigate('trainer')}><span aria-hidden="true">▷</span>视频口语</button>
        <button className={tab === 'books' ? 'selected' : ''} disabled={locked} onClick={() => void navigate('books')}><span aria-hidden="true">▥</span>书籍精读</button>
        <button className={tab === 'learning' ? 'selected' : ''} disabled={locked} onClick={() => void navigate('learning')}><span aria-hidden="true">▤</span>学习</button>
        <button className={tab === 'methods' ? 'selected' : ''} disabled={locked} onClick={() => void navigate('methods')}><span aria-hidden="true">◇</span>学习方法</button><button className={tab === 'settings' ? 'selected' : ''} disabled={locked} onClick={() => void navigate('settings')}><span aria-hidden="true">⚙</span>设置</button>
      </nav><div className="sh-connection-card"><span className={`sh-dot ${connection.ready ? 'ready' : ''}`}/><strong>ChatGPT 网页</strong><small>{connection.ready ? '已连接，随时可以开口' : '连接后开始第一次练习'}</small><button disabled={busy} onClick={() => void run(async () => setConnection(await window.speaksub.showConnectionPage()))}>{connection.ready ? '打开网页 ↗' : '连接 ChatGPT →'}</button></div><footer>留一点时间，给自己的表达。</footer></aside>
      <main className={`sh-content${tab === 'trainer' ? ' sh-trainer-content' : tab === 'books' ? ' sh-book-content' : ''}`}>
        {error && <div className="sh-error" role="alert">{error}<button aria-label="关闭提示" onClick={() => setError('')}>×</button></div>}
        {result?.reviewPending && <p className="sh-muted" role="status">对话已保存，ChatGPT 正在后台生成复盘。</p>}
        {tab === 'practice' && <>
          <header className="sh-page-heading"><div><span className="sh-eyebrow">每日英语练习</span><h1>{session ? '慢慢说，我在听。' : '今天，从一句话开始。'}</h1><p>{session ? '留意让你想收藏的表达，也允许自己停顿。' : '轻松聊几句，或者带着你感兴趣的内容来。'}</p></div><div className="sh-mode" role="group" aria-label="交流方式"><button disabled={locked} aria-pressed={preferences.mode === 'voice'} onClick={() => setPreferences(p => ({ ...p, mode: 'voice' }))}>语音</button><button disabled={locked} aria-pressed={preferences.mode === 'text'} onClick={() => setPreferences(p => ({ ...p, mode: 'text' }))}>文字</button></div></header>
          {!session && lifecycle !== 'starting' && <>
            {pendingCards && <section className="sh-result"><strong>卡片练习已准备好 · {pendingCards.cardIds.length} 张 · 约 {pendingCards.minutes} 分钟</strong><p>连接后可继续这组卡片，也可以在右上角切换语音或文字。</p><button className="sh-primary" disabled={busy} onClick={() => void start('daily', pendingCards)}>继续卡片练习</button> <button className="sh-link" onClick={() => setPendingCards(undefined)}>取消这组安排</button></section>}
            <section className="sh-quick-section" aria-label="轻松开始"><div className="sh-section-label"><h2>不想准备？直接聊。</h2><span>AI 来开个头，你只需要接一句</span></div><div className="sh-quick-grid">
              <button className="sh-scene sh-daily" disabled={!loaded || busy} onClick={() => void start('daily')}><span className="sh-scene-icon">☕</span><span className="sh-scene-kicker">日常生活聊天</span><strong>随便聊聊</strong><p>吃了什么、最近的小事、突然的念头。<br/>不用想话题，轻轻松松开口。</p><span className="sh-scene-action">{connection.ready ? '开始聊天' : '连接后开始'} <b>↗</b></span></button>
              <button className="sh-scene sh-debate" disabled={!loaded || busy} onClick={() => void start('debate')}><span className="sh-scene-icon">↔</span><span className="sh-scene-kicker">情景角色扮演</span><strong>来场小辩论</strong><p>选一边，AI 来站另一边。<br/>生活里的小观点，没有标准答案。</p><span className="sh-scene-action">{connection.ready ? '开始两方辩论' : '连接后开始'} <b>↗</b></span></button>
            </div></section>
            <section className="sh-custom"><div className="sh-section-label"><h2>我有想聊的内容</h2><span>主题 · 文章 · 一个问题</span></div><label className="sh-sr-only" htmlFor="practice-content">主题或材料</label><textarea id="practice-content" value={preferences.content} maxLength={20_000} disabled={busy} onChange={e => setPreferences(p => ({ ...p, content: e.target.value }))} placeholder={'写下一个话题，或把材料粘贴到这里。也可以告诉 AI 你希望怎么练。\n例如：讨论这篇文章，先让我复述，再围绕作者的观点追问。'}/><div className="sh-custom-footer"><span>{preferences.content.length ? `${preferences.content.length.toLocaleString()} / 20,000 字符` : '一段想法就够了，不必写成提示词。'}</span><button className="sh-primary" disabled={!loaded || busy || !preferences.content.trim()} onClick={() => void start('custom')}>围绕这些内容聊聊 <span>→</span></button></div></section>
            <section className="sh-coaching"><button className="sh-coaching-toggle" aria-expanded={coachingOpen} onClick={() => setCoachingOpen(!coachingOpen)}><div><strong>希望 AI 怎样陪练？</strong><p>{coachingSummary(preferences.coaching)}</p></div><span>{coachingOpen ? '收起 −' : '调整 ＋'}</span></button>{coachingOpen && <div className="sh-coaching-fields">{(Object.keys(coachingOptions) as Array<keyof CoachingPreferences>).map(key => <label key={key}>{coachingOptions[key].label}<select value={preferences.coaching[key]} onChange={e => setPreferences(p => ({ ...p, coaching: { ...p.coaching, [key]: e.target.value } }))}>{Object.entries(coachingOptions[key].choices).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>)}<small>自动保存，下次沿用。表达复杂度只影响 AI 的表达，不代表你的能力等级。</small></div>}</section>
          </>}
          {lifecycle === 'starting' && <section className="sh-session"><div className="sh-pulse"/><h2>正在请 ChatGPT 开个头…</h2><p>{automation.message}</p><button className="sh-secondary" onClick={() => void run(() => window.speaksub.cancelPracticeStart())}>取消启动</button></section>}
          {session && <section className="sh-session"><div className="sh-session-header"><div><span className="sh-eyebrow">正在练习</span><h2>{session.topic}</h2></div><button className="sh-primary" disabled={busy} onClick={() => void end()}>{lifecycle === 'ending' ? '正在保存…' : '结束并复盘'}</button></div><div className="sh-session-tools"><button className="sh-secondary" onClick={() => void run(async () => setSubtitle(await window.speaksub.toggleOverlay()))}>{subtitle.visible ? '隐藏悬浮字幕' : '显示悬浮字幕'}</button>{session.mode === 'voice' && <button className="sh-secondary" disabled={busy} onClick={() => void run(async () => setMicrophone(await window.speaksub.toggleMicrophoneGate()))}>{microphone.active ? '暂停麦克风' : '开启麦克风'} · {microphone.shortcut}</button>}<button className="sh-link" disabled={busy} onClick={() => void run(async () => setConnection(await window.speaksub.showConnectionPage()))}>打开 ChatGPT ↗</button></div><div className="sh-transcript" aria-live="polite" onMouseUp={lookupTranscriptSelection}>{events.filter(event => !event.isSetup).slice(-16).map(event => <article key={event.id} data-message-id={event.sourceMessageId}><b>{event.speaker === 'assistant' ? '陪练' : '我'}</b><p><AnnotatedText text={event.text} source={{ type: 'session', sessionId: event.sessionId, messageId: event.sourceMessageId }} disabled={busy || event.status !== 'complete'}><ClickableTranscriptText text={event.text} onWord={word => { if (event.status !== 'complete') return; setLookup(current => ({ query: word, context: event.text, messageId: event.sourceMessageId, instance: (current?.instance ?? 0) + 1 })) }}/></AnnotatedText></p></article>)}{!events.length && <p className="sh-muted">对话开始后，文字会出现在这里。悬浮字幕中可以查词和收藏句子。</p>}</div>{session.mode === 'text' && <form className="sh-message-form" onSubmit={e => { e.preventDefault(); void send() }}><input aria-label="发送消息" value={message} disabled={busy} onChange={e => setMessage(e.target.value)} placeholder="写下你的回答…"/><button className="sh-primary" disabled={busy || sending || !message.trim()}>{sending ? '发送中…' : '发送'}</button></form>}{busy && <p className="sh-muted">{automation.message}</p>}{lookup && <DictionaryPopover key={lookup.instance} query={lookup.query} sentence={lookup.context} favoriteTerm={lookup.query} onFavorite={async term => { await window.speaksub.saveSessionFavorite(term, lookup.messageId) }} onClose={() => setLookup(undefined)} className="dictionary-floating"/>}</section>}
          {result && !session && <section className="sh-result"><strong>这次开口，已经留下记录。</strong><p>{result.review?.summary ?? '完整对话与收藏已保存，可以到学习页继续回顾。'}</p><button className="sh-link" onClick={() => setTab('learning')}>去学习页看看 →</button></section>}
          <p className="sh-bottom-note">不需要说得完美。愿意开口，就是今天的进步。</p>
        </>}
        {tab === 'trainer' && <VideoTrainer initial={trainerInitial} reviewPending={result?.reviewPending} onLearning={() => setTab('learning')}/>}
        {tab === 'books' && <BookReader initial={bookInitial} hidden={connection.pageVisible} chat={{ session, events, ready: connection.ready, busy, microphone, start: startBook, startVoice: at => startBook(at), end }}/>}
        {tab === 'learning' && <LearningCenter onOpenBook={source => { setBookInitial(source); setTab('books') }} pendingReviewId={result?.reviewPending ? result.session.id : undefined} onStudySettings={() => setTab('settings')} onPracticeCards={practiceCards} onOpenMaterial={(materialId, sentenceId) => { setTrainerInitial({ materialId, sentenceId }); setTab('trainer') }}/>}
        {tab === 'methods' && <MethodologyLibrary/>}
        {tab === 'settings' && <><header className="sh-page-heading"><div><span className="sh-eyebrow">个性化设置</span><h1>让练习更顺手。</h1><p>连接 ChatGPT，调整字幕，保存你的学习记录。</p></div></header><PromptSettings preferences={preferences} disabled={!loaded || locked} onChange={changes => setPreferences(p => ({ ...p, ...changes }))}/><StudySelectorSettings disabled={!loaded || locked}/><DictionarySettings/><section className="sh-settings-panel"><h2>ChatGPT 连接</h2><p>{connection.ready ? '已连接你的 ChatGPT 网页账号。' : '先登录 ChatGPT，即可使用网页语音或文字对话。'}</p><button className="sh-secondary" onClick={() => void run(async () => setConnection(await window.speaksub.showConnectionPage()))}>打开连接页</button></section><section className="sh-settings-panel"><h2>悬浮字幕</h2><div className="sh-settings-grid"><label>显示内容<select value={subtitle.mode} onChange={e => void updateSubtitle({ mode: e.target.value as SubtitlePreferences['mode'] })}><option value="both">双方对话</option><option value="assistant">AI 回复</option><option value="user">我的表达</option></select></label><label>字号 · {subtitle.fontSize}<input type="range" min="12" max="64" value={subtitle.fontSize} onChange={e => void updateSubtitle({ fontSize: Number(e.target.value) })}/></label><label>AI 字幕颜色<input type="color" value={subtitle.assistantColor} onChange={e => void updateSubtitle({ assistantColor: e.target.value })}/></label><label>我的字幕颜色<input type="color" value={subtitle.userColor} onChange={e => void updateSubtitle({ userColor: e.target.value })}/></label></div><button className="sh-secondary" onClick={() => void run(() => window.speaksub.toggleOverlay())}>{subtitle.visible ? '隐藏字幕' : '预览字幕'}</button></section><details className="sh-settings-panel"><summary>字幕壁纸与外观</summary><SubtitleAppearance settings={subtitle}/></details><section className="sh-settings-panel"><h2>麦克风快捷键</h2><p>在 ChatGPT 网页语音中开启或暂停麦克风。输入例如 F9 或 Control+Shift+M。</p><div className="sh-inline"><input aria-label="麦克风快捷键" value={shortcut} onChange={e => setShortcut(e.target.value)}/><button className="sh-secondary" onClick={() => void run(async () => { const saved = await window.speaksub.saveMicrophoneShortcut(shortcut); setShortcut(saved); setMicrophone(m => ({ ...m, shortcut: saved })) })}>保存快捷键</button></div></section><LearningTransfer disabled={!loaded || locked} onBusy={setTransferring} prepare={async () => { await saving.current.catch(() => undefined); await window.speaksub.savePracticePreferences(preferences) }} onImported={(directory, next) => { setArchive(directory); if (next) setPreferences(next) }}/><section className="sh-settings-panel"><h2>本地学习记录</h2><p className="sh-path">{archive}</p><button className="sh-secondary" onClick={() => void run(async () => { const directory = await window.speaksub.chooseArchiveDirectory(); if (directory) setArchive(directory) })}>选择记录文件夹</button><p className="sh-muted">选择后使用该文件夹中的记录，已有文件不会自动搬移。复盘通过 ChatGPT 网页完成。</p></section></>}
      </main>
    </div>
  </div>
}
