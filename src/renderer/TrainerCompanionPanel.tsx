import { AnnotatedText } from './AnnotatedText'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { companionModeLabels, type CompanionState } from '../shared/trainer-companion'
import { trainerSentenceGroupAt, trainerSentenceNumber, type TrainerMaterial } from '../shared/trainer'
import type { PracticeLifecycle, TranscriptEvent } from '../shared/types'
import { mergeTranscriptEvent } from '../shared/transcript'
import { userFacingError } from '../shared/user-facing-error'
import { CompanionVoiceIcon } from './CompanionVoiceIcon'

export function TrainerCompanionPanel({ material, blocked, onBusy, onCollapsed }: { material: TrainerMaterial; blocked: boolean; onBusy: (busy: boolean) => void; onCollapsed?: (collapsed: boolean) => void }) {
  const api = window.speaksub.companion
  const [state, setState] = useState<CompanionState>(), [events, setEvents] = useState<TranscriptEvent[]>([])
  const [lifecycle, setLifecycle] = useState<PracticeLifecycle>('idle'), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const [collapsed, setCollapsed] = useState(false), [otherSession, setOtherSession] = useState(false), [ready, setReady] = useState(false)
  const [overlayVisible, setOverlayVisible] = useState(false)
  const [waitingForLogin, setWaitingForLogin] = useState(false)
  const pendingStart = useRef<Parameters<typeof api.start>[0] | undefined>(undefined)
  const running = useRef(false), alive = useRef(true), transcript = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const sentenceGroup = trainerSentenceGroupAt(material.sentences, material.progress.index)
  const sentence = sentenceGroup.chunks[0]
  const sentenceNumber = trainerSentenceNumber(material.sentences, material.progress.index)
  const owned = state?.source.materialId === material.id
  const active = owned ? state : undefined
  const busy = pending || Boolean(state?.busy) || lifecycle === 'starting' || lifecycle === 'ending'
  const act = async (work: () => Promise<unknown>) => {
    if (running.current) return
    running.current = true; setPending(true); setError(''); onBusy(true)
    try { await work() } catch (e) { if (alive.current) setError(userFacingError(e)) }
    finally { running.current = false; onBusy(false); if (alive.current) setPending(false) }
  }
  useEffect(() => {
    if (!api) return
    alive.current = true
    let seq = 0
    const sync = () => {
      const token = ++seq
      void Promise.all([api.state(), window.speaksub.getState()]).then(([next, app]) => {
        if (!alive.current || token !== seq) return
        setState(next); setLifecycle(app.lifecycle); setOtherSession(Boolean(app.session && !app.session.trainerContext)); setReady(app.connection.ready); setOverlayVisible(app.settings.visible)
        setEvents(current => current.filter(e => e.sessionId === app.session?.id).reduce(mergeTranscriptEvent, app.events))
      }).catch(e => { if (alive.current) setError(userFacingError(e)) })
    }
    sync()
    const off = [api.onState(next => { setState(next); sync() }), window.speaksub.onTranscript(event => setEvents(current => mergeTranscriptEvent(current, event))), window.speaksub.onPracticeEnded(() => { setState(undefined); sync() }), window.speaksub.onConnectionState(connection => setReady(connection.ready)), window.speaksub.onSubtitleSettings(s => setOverlayVisible(s.visible)), window.speaksub.onAutomationStatus(sync)]
    return () => { alive.current = false; seq++; off.forEach(fn => fn()) }
  }, [api])
  useLayoutEffect(() => { if (followLatest.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight }, [events, collapsed])
  useEffect(() => { if (!state) { setCollapsed(false); onCollapsed?.(false) } }, [state?.sessionId])
  const start = () => act(async () => {
    if (!ready) { pendingStart.current = { materialId: material.id, sentenceId: sentence.id, mode: material.progress.mode }; setWaitingForLogin(true); await window.speaksub.showConnectionPage(); return }
    followLatest.current = true; setEvents([]); setState(await api.start({ materialId: material.id, sentenceId: sentence.id, mode: material.progress.mode })); setCollapsed(false)
  })
  useEffect(() => {
    if (!ready || !waitingForLogin || !pendingStart.current || blocked) return
    const request = pendingStart.current; pendingStart.current = undefined; setWaitingForLogin(false)
    void act(async () => { followLatest.current = true; setEvents([]); setState(await api.start(request)); setCollapsed(false) })
  }, [ready, waitingForLogin, blocked])
  const update = () => act(async () => { if (active) setState(await api.context({ sessionId: active.sessionId, materialId: material.id, sentenceId: sentence.id })) })
  const changed = active && active.source.sentenceId !== sentence.id && active.source.mode !== 'flow'
  const mode = active?.source.mode ?? material.progress.mode
  const coverage = active?.coverage
  const coverageLabel = coverage ? `已发送全文：共 ${coverage.total} 句` : '材料范围未记录'
  return <aside className={`vt-companion ${collapsed ? 'collapsed' : ''}`} aria-label="视频 AI 陪练">
    <header className="vt-companion-heading"><div><h2>AI 陪练</h2><small>{companionModeLabels[mode]}{active && mode !== material.progress.mode ? ' · 沿用本次方式' : ''}</small></div>{active && <button className="sh-link" disabled={busy} onClick={() => void act(async () => { if (!collapsed) await api.pause(); setCollapsed(!collapsed); onCollapsed?.(!collapsed) })}>{collapsed ? '展开' : '收起'}</button>}</header>
    {(error || state?.warning) && <p className="sh-error" role="alert">{error || state?.warning}</p>}
    {waitingForLogin && <p className="vt-companion-login">登录完成后继续开启这次陪练。<button className="sh-link" onClick={() => { pendingStart.current = undefined; setWaitingForLogin(false) }}>取消安排</button></p>}
    {lifecycle === 'starting' && <button className="sh-link" onClick={() => void window.speaksub.cancelPracticeStart().catch(e => setError(userFacingError(e)))}>取消启动</button>}
    {!collapsed && <>
      <div className={`vt-companion-voice${active?.paused ? ' needs-resume' : ''}`}>
        {active && <p role="status">{busy ? lifecycle === 'ending' ? '正在保存…' : '正在准备或切换…' : active.paused ? '聊天已暂停 · 麦克风已关闭' : '语音聊天中 · 麦克风已开启'}</p>}
        <button className="sh-primary vt-companion-action" disabled={busy || blocked || !api || (!active && (Boolean(state && !owned) || otherSession))} onClick={() => active ? void act(async () => setState(active.paused ? await api.resume() : await api.pause())) : void start()}><CompanionVoiceIcon kind={!active || active.paused ? 'microphone' : 'pause'}/><span>{active ? active.paused ? active.warning ? '重试开启语音' : '继续语音聊天' : '暂停语音聊天' : busy ? '正在开启陪练…' : ready ? '开启语音陪练' : '连接 ChatGPT，开始陪练'}</span><CompanionVoiceIcon kind="arrow"/></button>
      </div>
      <section className="vt-companion-context"><div className="vt-companion-source"><small>{active ? mode === 'flow' ? '正在聊 · 整篇材料' : `AI 当前聚焦：第 ${active.source.index + 1} 句` : mode === 'flow' ? '将提供整篇材料' : '一次提供全文，切句时同步进度'}</small>{active && mode !== 'flow' && <button className="sh-link" disabled={busy || blocked || !changed} onClick={() => void update()}>聊当前句 →</button>}</div><small className="vt-companion-next">本地学到：第 {sentenceNumber} 句{active && ` · ${coverageLabel}`}</small>{mode === 'blind' ? <p>原文暂时收起，按需要获取提示。</p> : <details key={`${active?.source.sentenceId ?? sentence.id}:${mode}`}><summary>{mode === 'flow' ? material.title : (active?.source.quote ?? sentenceGroup.text).split('\n')[0]}</summary><p>{mode === 'flow' ? material.title : active?.source.quote ?? sentenceGroup.text}</p></details>}{changed && <small className="vt-companion-next">当前句尚未同步，可点“聊当前句”重试。</small>}{active?.warning && <small role="status" className="vt-companion-next">{active.warning}</small>}</section>
      {!active ? <div className="vt-companion-welcome"><h3>把表达，聊成自己的话。</h3><p>{(state && !owned) || otherSession ? '另一场 AI 对话正在进行，请先结束原讨论。' : '围绕这份材料聊观点、聊生活，也可以随时问一句。'}</p></div>
      : <>
        <div className="vt-companion-transcript" ref={transcript} aria-label="双方聊天记录" aria-live="polite" onScroll={event => { const el = event.currentTarget; followLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>{events.filter(e => e.sessionId === active.sessionId && !e.isSetup).map(event => <article key={event.id} className={event.speaker}><small>{event.speaker === 'assistant' ? '陪练' : '我'}</small><p><AnnotatedText text={event.text} source={{ type: 'session', sessionId: event.sessionId, messageId: event.sourceMessageId }} disabled={busy || event.status !== 'complete'} onStart={() => { followLatest.current = false }}/></p></article>)}{!events.some(e => e.sessionId === active.sessionId && !e.isSetup) && <p className="sh-muted">{active.voiceReady ? '等待对话文字同步…' : '材料已发送，可以重试开启语音。'}</p>}</div>
        <footer className="vt-companion-review"><div className="vt-companion-tools"><button className="sh-link" onClick={() => void act(async () => { const settings = await window.speaksub.toggleOverlay(); setOverlayVisible(settings.visible) })}>{overlayVisible ? '隐藏悬浮字幕' : '显示悬浮字幕'}</button><button className="sh-link" onClick={() => void window.speaksub.showConnectionPage().catch(e => setError(userFacingError(e)))}>打开网页 ↗</button></div><button className="vt-companion-finish" disabled={busy || blocked} onClick={() => void act(async () => { const ended = await window.speaksub.endPractice(); setState(undefined); setEvents([]); if (ended.error) setError(ended.error) })}><span>{lifecycle === 'ending' ? '正在保存…' : '结束并复盘'}</span><CompanionVoiceIcon kind="arrow"/></button></footer>
      </>}
    </>}
  </aside>
}
