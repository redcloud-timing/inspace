import { useEffect, useRef, useState } from 'react'
import { bookQuote, type BookChapter, type BookPosition } from '../shared/books'
import type { MicrophoneGateState, PracticeSession, TranscriptEvent } from '../shared/types'
import { userFacingError } from '../shared/user-facing-error'

export interface DiscussionProps {
  session?: PracticeSession
  microphone?: MicrophoneGateState
  startVoice?: (at: BookPosition) => Promise<void>
  events: TranscriptEvent[]
  ready: boolean
  busy: boolean
  start: (at: BookPosition, question: string, context: boolean) => Promise<void>
  end: () => Promise<void>
}
export interface Focus { data: BookChapter; index: number; at: BookPosition }
export function BookDiscussion({ chat, focus, current, close, refocus }: {
  chat: DiscussionProps; focus: Focus; current: Focus; close: () => void; refocus: () => void
}) {
  const [context, setContext] = useState(false)
  const [question, setQuestion] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const { session, ready } = chat
  const busy = sending || chat.busy
  const quote = bookQuote(focus.data, focus.index, context)
  const prefix = [quote.previous, quote.current].filter(Boolean).join('\n\n') + '\n\n'
  const different = current.data !== focus.data || current.index !== focus.index
  const messages = chat.events.filter(e => e.sessionId === session?.id && !e.isSetup)
  const oversize = !session && quote.previous.length + quote.current.length > 2000
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [chat.events])
  const send = async () => {
    if (!question.trim() || busy || oversize) return
    setSending(true)
    setError('')
    try {
      if (session) await window.speaksub.sendPracticeMessage(question.trim())
      else await chat.start(focus.at, question, context)
      setQuestion('')
    } catch (e) { setError(userFacingError(e)) }
    finally { setSending(false) }
  }
  return <aside className="bk-discussion">
    <header><strong>讨论第 {focus.at.chapter + 1} 章 · 第 {focus.index + 1} 句</strong>
      {session ? <button disabled={busy} onClick={() => void chat.end()}>结束并保存</button> :
        <button aria-label="关闭讨论" disabled={busy} onClick={close}>×</button>}</header>
    <div className="bk-log" ref={log} aria-live="polite">
      {quote.previous && <small>上文 · {quote.previous}</small>}
      <blockquote>{quote.current}</blockquote>
      {!session && <>
        {focus.index > 0 && <label><input type="checkbox" checked={context} onChange={e => setContext(e.target.checked)}/> 附带本章前文（最多两句）</label>}
        <p>发送时仅将所示引文和问题交给 ChatGPT，支持继续追问。</p>
        <div className="bk-questions">{['翻译并解释这句话', '分析句子结构', '哪些表达值得记住？'].map(q =>
          <button key={q} onClick={() => setQuestion(q)}>{q}</button>)}</div>
      </>}

      {messages.map(e => <p className={e.speaker === 'user' ? 'bk-ask' : 'bk-response'} key={e.id}>
        {e.speaker === 'user' && e.text.startsWith(prefix) ? e.text.slice(prefix.length) : e.text}
      </p>)}
      {session && !messages.some(m => m.speaker === 'assistant') && <p>正在等待回复…</p>}
    </div>
    {different && (session ? <small>仍在讨论原句。结束后可改聊当前句。</small> :
      <button disabled={busy} onClick={() => { setQuestion(''); setContext(false); setError(''); refocus() }}>改聊当前句</button>)}
    {(error || oversize) && <small role="alert">{error || '引用超过 2,000 字符，请取消上文或先分句。'}</small>}
    <form onSubmit={e => { e.preventDefault(); void send() }}>
      <textarea aria-label="精读问题" placeholder={session ? '继续追问…' : '写下你的问题…'} value={question}
        onChange={e => setQuestion(e.target.value)} maxLength={1000} disabled={busy}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (ready) void send() } }}/>
      {ready ? <button className="sh-primary" disabled={busy || !question.trim() || oversize}>{busy ? '请稍候…' : '发送'}</button> :
        <button className="sh-primary" type="button" onClick={() => void window.speaksub.showConnectionPage()}>连接 ChatGPT</button>}
    </form>
  </aside>
}
