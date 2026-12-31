import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { bookFonts, bookThemes, bookUnit, bookVoices, defaultBookAppearance, locate, sentenceText, type Book, type BookAppearance,
  type BookChapter, type BookEdit, type BookPlayback, type BookPosition, type BookProgress, type BookSource } from '../shared/books'
import type { MicrophoneGateState, PracticeSession } from '../shared/types'
import { userFacingError } from '../shared/user-facing-error'
import { DictionaryPopover, readSelectedSelection } from './DictionaryPopover'
import { useBookAudio, useBookPrefetch } from './useBookAudio'
import './books.css'

type Page = { book: Book; data: BookChapter; index: number; progress: BookProgress }
export interface BookChat {
  session?: PracticeSession
  microphone?: MicrophoneGateState
  subtitleVisible?: boolean
  toggleSubtitle?: () => void | Promise<void>
  ready: boolean
  busy: boolean
  startVoice?: (at: BookPosition) => Promise<void>
  end: () => Promise<void>
}
type ReaderStyle = CSSProperties & { '--bk-font': string; '--bk-font-size': string; '--bk-leading': string }
const api = () => window.speaksub.books
const words = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g
const unitEndOf = (p: Page) => Math.max(p.index, Math.min(p.progress.unitEnd ?? p.index, p.data.sentences.length - 1))
const currentText = (p: Page) => bookUnit(p.data, p.index, unitEndOf(p)).text
const themeLabels: Record<BookAppearance['theme'], string> = { paper: '米白', white: '纯白', green: '护眼绿', night: '夜间' }
const fontLabels: Record<BookAppearance['font'], string> = { serif: '衬线', sans: '无衬线', mono: '等宽' }
const fontStacks: Record<BookAppearance['font'], string> = {
  serif: "Georgia, 'Times New Roman', 'Songti SC', SimSun, serif",
  sans: "'Segoe UI', 'Microsoft YaHei', 'PingFang SC', Arial, sans-serif",
  mono: "Consolas, 'Cascadia Mono', 'Courier New', monospace"
}
function position(page: Page, index: number, end = index): Page {
  const { paragraph, offset } = page.data.sentences[index]
  return { ...page, index, progress: { ...page.progress, paragraph, offset, unitEnd: end > index ? end : undefined } }
}
function fraction(book: Book) {
  const n = book.chapters.slice(0, book.progress.chapter).reduce((sum, c) => sum + c.count, 0)
  return 100 * (n + (book.progress.sentence ?? 0)) / book.chapters.reduce((sum, c) => sum + c.count, 0)
}

function bookLine(data: BookChapter, i: number, selected = false, spoken?: number, wordBase = 0) {
  const s = data.sentences[i]
  const raw = data.paragraphs[s.paragraph].slice(s.offset, s.end)
  const value = raw.trim()
  return <Fragment key={i}>{raw.slice(0, raw.indexOf(value))}
    <span data-sentence={i} className={selected ? 'bk-sentence bk-current' : 'bk-sentence'} aria-current={selected || undefined}>
      {selected ? value.split(/([A-Za-z]+(?:['’\-][A-Za-z]+)*)/g).map((w, n) => n % 2 ?
        <button key={n} className={'dict-inline-word' + (spoken === wordBase + (n - 1) / 2 ? ' spoken' : '')}>{w}</button> : w) : value}
    </span>{raw.slice(raw.trimEnd().length)}</Fragment>
}

export function BookReader({ initial, chat, hidden }: { initial?: BookSource; chat: BookChat; hidden: boolean }) {
  const [library, setLibrary] = useState<Book[]>([])
  const [page, setPage] = useState<Page>()
  const [working, setWorking] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const busy = working || syncing || chat.busy
  const voiceId = chat.session?.mode === 'voice' ? chat.session.id : undefined
  const talking = !!voiceId && !!chat.microphone?.active
  const [aiVoicePreference, setAiVoicePreference] = useState<{ id?: string; enabled: boolean }>({ enabled: true })
  const aiVoiceOn = aiVoicePreference.id === voiceId ? aiVoicePreference.enabled : true
  const opening = useRef(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [removing, setRemoving] = useState('')
  const [mode, setMode] = useState<'read' | 'blind'>('read')
  const [reveal, setReveal] = useState(false)
  const [lookup, setLookup] = useState('')
  const lookupAt = useRef(0)
  const [jumping, setJumping] = useState(false)
  const [editing, setEditing] = useState(false)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [pageInfo, setPageInfo] = useState({ page: 1, pages: 1 })
  const split = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const audio = useBookAudio(setError)
  const appearance = page?.progress.appearance ?? defaultBookAppearance
  const playback: BookPlayback = page?.progress.playback ?? 'continuous'
  const playbackRef = useRef<BookPlayback>(playback)
  playbackRef.current = playback
  useBookPrefetch(hidden || editing ? undefined : page)
  // Keep the rest of a long chapter stable during word highlighting.
  const paragraphs = useMemo(() => {
    const data = page?.data
    if (!data) return []
    const groups = data.paragraphs.map((): number[] => [])
    data.sentences.forEach((s, i) => groups[s.paragraph].push(i))
    return groups.map((group, p) => ({ group, line: <p key={p} lang="en">{group.map(i => bookLine(data, i))}</p> }))
  }, [page?.data])
  const measure = useCallback(() => {
    const view = scroll.current
    if (!view) return
    const height = view.clientHeight
    const pages = height > 0 ? Math.max(1, Math.ceil(view.scrollHeight / height)) : 1
    const current = height > 0 ? Math.min(pages, Math.max(1, Math.floor((view.scrollTop + 1) / height) + 1)) : 1
    setPageInfo(previous => previous.page === current && previous.pages === pages ? previous : { page: current, pages })
  }, [])
  useLayoutEffect(() => {
    const view = scroll.current
    const line = view?.querySelector('.bk-current')
    if (view && line) {
      const bounds = view.getBoundingClientRect(), rect = line.getBoundingClientRect()
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
        view.scrollTop = Math.max(0, view.scrollTop + rect.top - bounds.top - Math.max(12, (bounds.height - rect.height) / 3))
      }
    }
    measure()
  }, [page?.data, page?.index, page?.progress.unitEnd, appearance.theme, appearance.font, appearance.fontSize, appearance.lineHeight, mode, reveal, hidden, measure])
  useEffect(() => {
    window.addEventListener('resize', measure)
    const view = scroll.current
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    if (view && observer) observer.observe(view)
    return () => { window.removeEventListener('resize', measure); observer?.disconnect() }
  }, [page?.data, hidden, measure])
  const version = useRef(0)
  const mounted = useRef(false)
  const silence = () => {
    if (voiceId && (talking || opening.current)) void api().mute(voiceId).catch(e => setError(userFacingError(e)))
  }
  const pauseReadingAudio = () => {
    if (voiceId) void api().audio(voiceId, false, true).catch(e => setError(userFacingError(e)))
  }
  const show = (next: Page) => {
    setPage(next)
    setSaved(false)
    setJumping(false)
    setEditing(false)
    setLookup('')
    setReveal(false)
    void api().save(next.progress).catch(e => setError('进度未保存。' + userFacingError(e)))
  }
  const syncContext = (next: Page) => {
    if (!voiceId) return
    void api().context(voiceId, next.progress)
      .catch(e => setError('AI 未同步当前阅读位置，下次点击句子会重试。' + userFacingError(e)))
  }
  const run = async (job: () => Promise<void>) => {
    setError('')
    setWorking(true)
    try { await job() } catch (e) { setError(userFacingError(e)) }
    finally { setWorking(false) }
  }
  const open = async (book: Book, source?: BookSource) => {
    const progress = { ...book.progress, chapter: source?.chapter ?? book.progress.chapter }
    const data = await api().chapter(book.id, progress.chapter)
    const index = locate(data, source ?? progress)
    if (index < 0) throw new Error('找不到原文位置。')
    const end = source ? index : Math.max(index, Math.min(book.progress.unitEnd ?? index, data.sentences.length - 1))
    if (mounted.current) show(position({ book, data, index, progress }, index, end))
  }
  useEffect(() => {
    mounted.current = true
    let ignore = false
    void run(async () => {
      const books = await api().list()
      if (ignore) return
      setLibrary(books)
      if (initial) {
        const book = books.find(b => b.id === initial.id)
        if (!book) throw new Error('原书已移除，请重新导入同一份 EPUB。')
        await open(book, initial)
      }
    })
    return () => { mounted.current = false; ignore = true; version.current++ }
  }, [])
  useEffect(() => {
    if (hidden) { silence(); pauseReadingAudio(); audio.stop(); setLookup(''); version.current++ }
  }, [hidden])
  useEffect(() => {
    if (!voiceId || hidden || working || audio.status !== 'idle') return
    void api().audio(voiceId, aiVoiceOn).catch(e => setError('AI 语音开关未同步。' + userFacingError(e)))
  }, [voiceId, hidden, working, audio.status, aiVoiceOn])
  const active = Boolean(chat.session) || chat.busy
  const stop = () => { version.current++; audio.stop() }
  const localAudio = (action: () => void) => {
    if (!voiceId) return action()
    const token = version.current
    void run(async () => {
      await api().mute(voiceId)
      await api().audio(voiceId, false)
      setAiVoicePreference({ id: voiceId, enabled: false })
      if (token === version.current) action()
    })
  }
  const jump = (p: Page, chapter: number, last = false, autoplay = false) => {
    stop()
    if (!p.book.chapters[chapter]) return
    const token = version.current
    void run(async () => {
      const data = await api().chapter(p.book.id, chapter)
      if (token !== version.current) return
      const next = position({ ...p, data, progress: { ...p.progress, chapter } }, last ? data.sentences.length - 1 : 0)
      show(next)
      if (autoplay) speak(next)
      else syncContext(next)
    })
  }
  const move = (p: Page, delta: number, autoplay = false) => {
    const index = (delta > 0 ? unitEndOf(p) : p.index) + delta
    if (!p.data.sentences[index]) return jump(p, p.progress.chapter + delta, delta < 0, autoplay)
    goTo(p, index, autoplay)
  }
  const speak = (p: Page) => {
    const next = playbackRef.current === 'loop' ? position(p, p.index) : p
    audio.play(currentText(next), next.progress, () => {
      if (playbackRef.current === 'loop') speak(position(next, next.index))
      else move(next, 1, true)
    })
  }
  const goTo = (p: Page, index: number, autoplay = false) => {
    stop()
    const next = position(p, index)
    show(next)
    if (autoplay) speak(next)
  }
  const play = () => {
    if (page && audio.status === 'idle') localAudio(() => speak(page))
    else localAudio(() => audio.toggle())
  }
  const toggleVoice = async () => {
    if (!voiceId || !page) return
    if (talking || opening.current) { silence(); return }
    if (hidden || busy || jumping || editing || lookup) return
    stop()
    setError('')
    opening.current = true
    setSyncing(true)
    try { await api().talk(voiceId, page.progress) }
    catch (e) { setError(userFacingError(e)) }
    finally { opening.current = false; setSyncing(false) }
  }
  const toggleAiVoice = () => {
    if (!voiceId || chat.busy || working || syncing || audio.status !== 'idle') return
    const next = !aiVoiceOn
    void run(async () => {
      await api().audio(voiceId, next)
      setAiVoicePreference({ id: voiceId, enabled: next })
    })
  }
  useEffect(() => {
    if (voiceId) return api().onVoiceShortcut(id => { if (id === voiceId) void toggleVoice() })
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!page || busy || hidden || editing || lookup || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        (e.target as HTMLElement).closest('textarea,input,select') || !window.getSelection()?.isCollapsed) return
      if (e.code === 'Space' && !e.repeat) { play(); e.preventDefault() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const notice = error && <div role="alert" className="sh-error">{error}<button aria-label="关闭提示" onClick={() => setError('')}>×</button></div>
  if (!page) return <section className="bk-shelf">
    <header className="sh-page-heading"><div><span className="sh-eyebrow">书籍精读</span><h1>我的书架</h1>
      <p>从上次读到的句子继续，随时听读、查词和提问。</p></div>
      <button className="sh-primary" disabled={busy} onClick={() => void run(async () => {
        const book = await api().importEpub()
        if (book) { setLibrary(await api().list()); await open(book) }
      })}>{busy ? '正在读取…' : '＋ 导入 EPUB'}</button></header>
    {notice}
    {!library.length && !busy && <div className="bk-empty">
      <svg viewBox="0 0 180 120" width="180" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        <path fill="#cfdfce" d="M12 36Q55 24 90 49Q125 24 168 36V101Q128 89 90 110Q52 89 12 101Z"/>
        <path fill="#fffef8" d="M20 24Q62 19 90 43Q118 19 160 24V90Q120 84 90 104Q60 84 20 90Z"/>
        <path d="M90 43V104M33 43Q56 41 77 54M33 55Q56 53 77 66M33 67Q56 65 61 69M103 54Q124 41 147 43M103 66Q124 53 147 55"/>
        <path fill="#d39155" stroke="none" d="M119 9L135 4V45L127 39L119 49Z"/>
      </svg>
      <h2>选一本想读的英文书</h2>
      <p>导入后自动整理章节和句子，保留原段落。<br/>支持 100 MB 以内、正文未加密的 EPUB 2 / 3。</p>
    </div>}
    <div className="bk-grid">{library.map((book, i) => <article key={book.id}>
      <button className="bk-open" disabled={busy} onClick={() => void run(() => open(book))}>
        <span className={'bk-spine tone-' + i % 4} aria-hidden="true">{book.title.slice(0, 1)}</span>
        <span><strong>{book.title}</strong><small>{book.author || '作者未标注'}</small>
          <small>上次读到第 {book.progress.chapter + 1} / {book.chapters.length} 章 · 第 {(book.progress.sentence ?? 0) + 1} 句</small>
          <progress aria-label="已读章节位置" value={fraction(book)} max={100}/></span>
      </button>
      <footer>{removing === book.id ? <><small>保留原文件和收藏</small><button onClick={() => setRemoving('')}>取消</button>
        <button disabled={busy} onClick={() => void run(async () => { await api().remove(book.id); setLibrary(await api().list()); setRemoving('') })}>确认移除</button></> :
        <><button onClick={() => setRemoving(book.id)}>移除</button><button disabled={busy} onClick={() => void run(() => open(book))}>继续精读 →</button></>}</footer>
    </article>)}</div>
    <p className="sh-muted">书籍保存在当前学习档案。首次朗读通过 Edge 在线生成，已缓存的句子可以离线重听。</p>
  </section>

  const { progress, index, data, book } = page
  const end = unitEndOf(page)
  const unit = bookUnit(data, index, end)
  const text = unit.text
  const sentence = data.sentences[index]
  const editText = sentenceText(data, sentence)
  const blind = mode === 'blind' && !reveal
  const wordBases = new Map<number, number>()
  let wordCount = 0
  for (let i = index; i <= end; i++) {
    wordBases.set(i, wordCount)
    wordCount += sentenceText(data, data.sentences[i]).match(words)?.length ?? 0
  }
  const rangeLabel = end > index ? `第 ${index + 1}–${end + 1} 句` : `第 ${index + 1} 句`
  const readerStyle = {
    '--bk-font': fontStacks[appearance.font],
    '--bk-font-size': appearance.fontSize + 'px',
    '--bk-leading': String(appearance.lineHeight)
  } as ReaderStyle
  const update = (patch: Partial<BookProgress>) => {
    stop()
    show({ ...page, progress: { ...progress, ...patch } })
  }
  const changePlayback = (next: BookPlayback) => {
    if (busy || next === playback) return
    stop()
    const nextProgress = { ...progress, playback: next }
    show(next === 'loop' ? position({ ...page, progress: nextProgress }, index) : { ...page, progress: nextProgress })
  }
  const changeAppearance = (patch: Partial<BookAppearance>) => {
    const nextAppearance = { ...appearance, ...patch }
    const next = { ...page, progress: { ...progress, appearance: nextAppearance } }
    setPage(next)
    void api().save(next.progress).catch(e => setError('外观未保存。' + userFacingError(e)))
  }
  const jumpToPage = (target: number) => {
    const view = scroll.current
    if (!view || view.clientHeight <= 0) return
    const pages = Math.max(1, Math.ceil(view.scrollHeight / view.clientHeight))
    const pageNumber = Math.max(1, Math.min(pages, target))
    view.scrollTop = (pageNumber - 1) * view.clientHeight
    measure()
  }
  const extend = () => {
    if (busy || end >= data.sentences.length - 1) return
    const next = { ...page, progress: { ...progress, unitEnd: end + 1 } }
    stop()
    show(next)
    syncContext(next)
  }
  const collapse = () => {
    if (busy || end === index) return
    const next = position(page, index)
    stop()
    show(next)
    syncContext(next)
  }
  const toggleBlind = () => {
    if (busy) return
    stop()
    setMode(mode === 'blind' ? 'read' : 'blind')
    setReveal(false)
    setLookup('')
    setEditing(false)
  }
  const edit = (change: BookEdit) => void run(async () => {
    stop()
    const updated = await api().edit(progress, change)
    const chapters = book.chapters.map((c, i) => i === progress.chapter ? { ...c, count: updated.sentences.length } : c)
    show(position({ ...page, book: { ...book, chapters }, data: updated }, locate(updated, progress)))
  })
  const favorite = async (term?: string) => {
    const at = term && lookup ? position(page, lookupAt.current).progress : progress
    await api().favorite(at, term)
    if (!term) setSaved(true)
  }
  const select = (i: number, term?: string) => {
    if (busy) return
    const next = position(page, i)
    if (voiceId) {
      stop()
      if (term) {
        const inside = i >= index && i <= end
        if (!inside) show(next)
        lookupAt.current = i
        setLookup(term)
      } else {
        show(next)
      }
      syncContext(next)
      return
    }
    if (term) {
      stop()
      const inside = i >= index && i <= end
      if (!inside) show(next)
      lookupAt.current = i
      localAudio(() => {
        syncContext(next)
        setLookup(term)
      })
      return
    }
    stop()
    show(next)
    localAudio(() => {
      syncContext(next)
      speak(next)
    })
  }
  return <section className={`bk-reader theme-${appearance.theme}`} style={readerStyle}>
    <header className="bk-top">
      <button disabled={active || busy} onClick={() => { stop(); setPage(undefined); void run(async () => setLibrary(await api().list())) }}>← 书架</button>
      <div className="bk-title"><strong title={book.title}>{book.title}</strong><small>{book.author || '作者未标注'}</small></div>
      <select aria-label="选择章节" disabled={busy} value={progress.chapter} onChange={e => jump(page, Number(e.target.value))}>
        {book.chapters.map((c, i) => <option key={i} value={i}>{i + 1} · {c.title}</option>)}
      </select>
      <button type="button" className="bk-aa" aria-expanded={appearanceOpen} onClick={() => setAppearanceOpen(value => !value)}>Aa <span>外观</span></button>
    </header>
    {appearanceOpen && <section className="bk-appearance" aria-label="阅读外观">
      <div className="bk-theme-list" role="group" aria-label="背景颜色">
        {bookThemes.map(theme => <button key={theme} type="button" className={`bk-theme-swatch theme-${theme}`} aria-label={`背景：${themeLabels[theme]}`} title={themeLabels[theme]} aria-pressed={appearance.theme === theme} onClick={() => changeAppearance({ theme })}><span aria-hidden="true"/></button>)}
      </div>
      <label className="bk-appearance-field">字体<select aria-label="正文字体" value={appearance.font} onChange={e => changeAppearance({ font: e.target.value as BookAppearance['font'] })}>
        {bookFonts.map(font => <option key={font} value={font}>{fontLabels[font]}</option>)}
      </select></label>
      <div className="bk-stepper"><span>字号</span><button type="button" aria-label="减小字号" disabled={appearance.fontSize <= 16} onClick={() => changeAppearance({ fontSize: Math.max(16, appearance.fontSize - 1) })}>A−</button><strong>{appearance.fontSize}</strong><button type="button" aria-label="增大字号" disabled={appearance.fontSize >= 34} onClick={() => changeAppearance({ fontSize: Math.min(34, appearance.fontSize + 1) })}>A+</button></div>
      <div className="bk-stepper"><span>行距</span><button type="button" aria-label="减小行距" disabled={appearance.lineHeight <= 1.4} onClick={() => changeAppearance({ lineHeight: Math.max(1.4, Number((appearance.lineHeight - 0.1).toFixed(2))) })}>−</button><strong>{appearance.lineHeight.toFixed(1)}</strong><button type="button" aria-label="增大行距" disabled={appearance.lineHeight >= 2.4} onClick={() => changeAppearance({ lineHeight: Math.min(2.4, Number((appearance.lineHeight + 0.1).toFixed(2))) })}>＋</button></div>
      <button type="button" className="bk-appearance-close" onClick={() => setAppearanceOpen(false)}>收起</button>
    </section>}
    {notice}
    <div className="bk-body">
      <div className="bk-page">
        <div className="bk-location">
          <span className="bk-chapter">第 {progress.chapter + 1} 章 · {book.chapters[progress.chapter].title}</span>
          <progress max={data.sentences.length} value={index + 1} aria-label="本章阅读进度"/>
          <div className="bk-pager">
            <button type="button" aria-label="上一页" disabled={busy || pageInfo.page <= 1} onClick={() => jumpToPage(pageInfo.page - 1)}>‹</button>
            {jumping ? <input type="number" aria-label="跳到第几页" min={1} max={pageInfo.pages} defaultValue={pageInfo.page} autoFocus
              onFocus={e => e.target.select()} onBlur={() => setJumping(false)} onKeyDown={e => {
                if (e.key === 'Escape') setJumping(false)
                if (e.key === 'Enter' && e.currentTarget.checkValidity() && e.currentTarget.value) {
                  jumpToPage(e.currentTarget.valueAsNumber)
                  setJumping(false)
                }
              }}/> :
              <button type="button" title="点击输入页码，回车跳转" disabled={busy} onClick={() => setJumping(true)}>第 {pageInfo.page} / {pageInfo.pages} 页</button>}
            <button type="button" aria-label="下一页" disabled={busy || pageInfo.page >= pageInfo.pages} onClick={() => jumpToPage(pageInfo.page + 1)}>›</button>
          </div>
        </div>
        <div className="bk-text" ref={scroll} onScroll={measure}>
          <div className={'bk-lines' + (mode === 'blind' ? ' is-blind' : '') + (reveal ? ' is-revealed' : '')} onClick={e => {
            const target = e.target as HTMLElement
            const unit = target.closest<HTMLElement>('[data-sentence]')
            if (unit && window.getSelection()?.isCollapsed) select(Number(unit.dataset.sentence), target.closest('.dict-inline-word')?.textContent ?? undefined)
          }} onMouseUp={e => {
            const phrase = readSelectedSelection(e.currentTarget, '[data-sentence]')
            if (phrase && phrase.text.length <= 120) select(Number(phrase.unit.dataset.sentence), phrase.text)
          }}>
            {paragraphs.map(({ group, line }, p) => <p key={p} lang="en">{group.map(i => i >= index && i <= end ? bookLine(data, i, true, audio.active, wordBases.get(i) ?? 0) : bookLine(data, i))}</p>)}
          </div>
        </div>
      </div>
    </div>
    <div className="bk-dock">
      {voiceId && <div className="bk-voice">
        <div className="bk-voice-state"><span role="status" className={talking ? 'bk-live' : ''}>{syncing ? '正在开启语音对话…' : talking ? '● 与 AI 对话中' : '已静音 · ' + rangeLabel}</span><small>点击句子只切换讨论语境；手动播放时自动静音 AI 对话，结束后不自动恢复</small></div>
        <div className="bk-voice-actions">
          <button type="button" role="switch" aria-checked={talking} className={'bk-voice-switch' + (talking ? ' is-on' : '')}
            disabled={!talking && (working || chat.busy || !!lookup || jumping || audio.status !== 'idle')}
            onClick={() => void toggleVoice()}>{syncing ? '正在开启…' : talking ? '与 AI 对话：开' : '与 AI 对话：关'} · {chat.microphone?.shortcut}</button>
          <button type="button" aria-pressed={aiVoiceOn} disabled={chat.busy || working || syncing || audio.status !== 'idle'}
            onClick={toggleAiVoice}>{aiVoiceOn ? 'AI 语音：开' : 'AI 语音：关'}</button>
          {chat.toggleSubtitle && <button type="button" disabled={busy} onClick={() => void chat.toggleSubtitle?.()}>{chat.subtitleVisible ? '隐藏字幕' : '显示字幕'}</button>}
          <button type="button" disabled={chat.busy} onClick={() => { stop(); void chat.end() }}>结束并保存</button>
        </div>
      </div>}
      <div className="bk-playbar">
        <button className="sh-primary bk-play-main" disabled={busy} onClick={play}>{{ loading: '取消加载', idle: '▶ 播放', playing: 'Ⅱ 暂停', paused: '▶ 继续' }[audio.status]}</button>
        <div className="bk-segment" role="group" aria-label="朗读方式">
          <button type="button" aria-pressed={playback === 'continuous'} disabled={busy} onClick={() => changePlayback('continuous')}>连续播放</button>
          <button type="button" aria-pressed={playback === 'loop'} disabled={busy} onClick={() => changePlayback('loop')}>单句循环</button>
        </div>
        <span className="bk-play-status">{audio.status === 'loading' ? '正在加载…' : audio.status === 'playing' ? '正在朗读' : audio.status === 'paused' ? '已暂停' : playback === 'loop' ? '单句循环' : voiceId ? '点句讨论' : '点句即听'}</span>
        <label className="bk-select-field">语速<select disabled={busy} aria-label="朗读速度" value={progress.rate} onChange={e => update({ rate: Number(e.target.value) })}>
          {[.6, .75, .8, .9, 1, 1.15, 1.25, 1.5].map(n => <option value={n} key={n}>{n}×</option>)}
        </select></label>
        <label className="bk-select-field">音色<select disabled={busy} aria-label="朗读音色" value={progress.voice} onChange={e => update({ voice: e.target.value as BookProgress['voice'] })}>
          {bookVoices.map(v => <option key={v} value={v}>{v.startsWith('en-GB') ? '英音' : '美音'} · {v.slice(6, -6)}</option>)}
        </select></label>
        <button type="button" className="bk-replay" disabled={busy} onClick={() => localAudio(() => speak(page))}>↻ 重播</button>
      </div>
      <div className="bk-actions">
        {!voiceId && chat.startVoice && <button type="button" className="bk-voice-start" disabled={busy || active}
          title="启动后保持静音；点击句子会把当前精读单元和附近段落同步给 ChatGPT，再手动开启对话提问"
          onClick={() => {
            stop(); setEditing(false); setLookup('')
            void run(async () => {
              if (chat.ready) await chat.startVoice!(progress)
              else await window.speaksub.showConnectionPage()
            })
          }}>{chat.ready ? '开启语音陪读' : '连接 AI 语音'}</button>}
        {mode === 'read' ? <button type="button" disabled={busy} onClick={toggleBlind}>盲听</button> : <>
          <button type="button" disabled={busy} onClick={() => setReveal(value => !value)}>{reveal ? '重新遮住' : '显示原文'}</button>
          <button type="button" disabled={busy} onClick={toggleBlind}>退出盲听</button>
        </>}
        {!blind && <button type="button" disabled={busy || saved} onClick={() => void run(() => favorite())}>{saved ? '★ 已收藏' : '☆ 收藏原句'}</button>}
        <button type="button" disabled={busy} aria-expanded={toolsOpen} onClick={() => setToolsOpen(value => !value)}>精读工具{end > index ? ` · ${end - index + 1} 句` : ''}</button>
        <span className="bk-hint">{voiceId ? '拖动阅读，点击任意句即可选中该句并与 AI 讨论；手动播放才朗读，并自动静音 AI 对话（麦克风与 AI 语音均需手动重新打开）。' : playback === 'loop' ? '拖动阅读，点击任意句设为循环；当前句会一直重复。空格播放或暂停。' : '拖动阅读，点击任意句从现在开始朗读；连续播放会自动读下去。空格播放或暂停。'}</span>
      </div>
      {toolsOpen && <div className="bk-tools" aria-label="精读工具">
        <div className="bk-unit" role="group" aria-label="精读单元">
          <span>{end > index ? `精读单元 · 第 ${index + 1}–${end + 1} 句` : '单句精读'}</span>
          {end > index && <button type="button" disabled={busy} onClick={collapse}>拆回首句</button>}
          <button type="button" disabled={busy || end >= data.sentences.length - 1} onClick={extend}>再并入一句</button>
          {end > index && <small>跨段时自动包含中间句</small>}
        </div>
        <div className="bk-options">
          <label title="允许 Edge 在线准备当前精读单元和后续 3 句，按本书记住"><input type="checkbox" checked={!!progress.prefetch} disabled={busy}
            onChange={e => update({ prefetch: e.target.checked })}/> 在线预取 3 句</label>
          {!voiceId && <button type="button" disabled={busy || active} onClick={() => { stop(); setEditing(!editing); setLookup('') }}>调整分句</button>}
        </div>
        {editing && <div className="bk-edit">
          <textarea ref={split} readOnly aria-label="在分句位置点击" value={editText}/>
          <div><button type="button" disabled={busy} onClick={() => edit(sentence.offset + data.paragraphs[sentence.paragraph].slice(sentence.offset, sentence.end).indexOf(editText) + (split.current?.selectionStart ?? 0))}>在光标处分句</button>
            <button type="button" disabled={busy || data.sentences[index + 1]?.paragraph !== sentence.paragraph} onClick={() => edit('merge')}>与下句合并</button>
            <button type="button" disabled={busy} onClick={() => edit('reset')}>还原本段</button></div>
        </div>}
      </div>}
    </div>
    {lookup && <DictionaryPopover key={lookup} query={lookup} sentence={text} favoriteTerm={lookup} onFavorite={favorite} onClose={() => setLookup('')} className="dictionary-floating"/>}
  </section>
}
