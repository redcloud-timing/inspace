import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { bookVoices, locate, sentenceText, type Book, type BookChapter, type BookEdit, type BookProgress,
  type BookSource } from '../shared/books'
import { userFacingError } from '../shared/user-facing-error'
import { BookDiscussion, type DiscussionProps, type Focus } from './BookDiscussion'
import { DictionaryPopover, readSelectedSelection } from './DictionaryPopover'
import { useBookAudio, useBookPrefetch } from './useBookAudio'
import './books.css'

type Page = { book: Book; data: BookChapter; index: number; progress: BookProgress }
const api = () => window.speaksub.books
const currentText = (p: Page) => sentenceText(p.data, p.data.sentences[p.index])
function position(page: Page, index: number): Page {
  const { paragraph, offset } = page.data.sentences[index]
  return { ...page, index, progress: { ...page.progress, paragraph, offset } }
}
function fraction(book: Book) {
  const n = book.chapters.slice(0, book.progress.chapter).reduce((sum, c) => sum + c.count, 0)
  return 100 * (n + (book.progress.sentence ?? 0)) / book.chapters.reduce((sum, c) => sum + c.count, 0)
}

function bookLine(data: BookChapter, i: number, spoken?: number) {
  const s = data.sentences[i]
  const raw = data.paragraphs[s.paragraph].slice(s.offset, s.end)
  const value = raw.trim()
  const selected = spoken !== undefined
  return <Fragment key={i}>{raw.slice(0, raw.indexOf(value))}
    <span data-sentence={i} className={selected ? 'bk-sentence bk-current' : 'bk-sentence'} aria-current={selected || undefined}>
      {selected ? value.split(/([A-Za-z]+(?:['’\-][A-Za-z]+)*)/g).map((w, n) => n % 2 ?
        <button key={n} className={'dict-inline-word' + (spoken === (n - 1) / 2 ? ' spoken' : '')}>{w}</button> : w) : value}
    </span>{raw.slice(raw.trimEnd().length)}</Fragment>
}

export function BookReader({ initial, chat, hidden }: { initial?: BookSource; chat: DiscussionProps; hidden: boolean }) {
  const [library, setLibrary] = useState<Book[]>([])
  const [page, setPage] = useState<Page>()
  const [working, setWorking] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const busy = working || syncing || chat.busy
  const voiceId = chat.session?.mode === 'voice' ? chat.session.id : undefined
  const talking = !!voiceId && !!chat.microphone?.active
  const opening = useRef(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [removing, setRemoving] = useState('')
  const [mode, setMode] = useState('read')
  const [reveal, setReveal] = useState(false)
  const [loop, setLoop] = useState(false)
  const [lookup, setLookup] = useState('')
  const [focus, setFocus] = useState<Focus>()
  const [jumping, setJumping] = useState(false)
  const [editing, setEditing] = useState(false)
  const split = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const audio = useBookAudio(setError)
  useBookPrefetch(hidden || editing ? undefined : page)
  // Keep the rest of a long chapter stable during word highlighting.
  const paragraphs = useMemo(() => {
    const data = page?.data
    if (!data) return []
    const groups = data.paragraphs.map((): number[] => [])
    data.sentences.forEach((s, i) => groups[s.paragraph].push(i))
    return groups.map((group, p) => ({ group, line: <p key={p} lang="en">{group.map(i => bookLine(data, i))}</p> }))
  }, [page?.data])
  useLayoutEffect(() => {
    const view = scroll.current
    const line = view?.querySelector('.bk-current')
    if (!view || !line) return
    const bounds = view.getBoundingClientRect(), rect = line.getBoundingClientRect()
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
      view.scrollTop += rect.top - bounds.top - Math.max(12, (bounds.height - rect.height) / 3)
    }
  }, [page?.data, page?.index, mode, reveal, hidden, Boolean(focus)])
  const version = useRef(0)
  const mounted = useRef(false)
  const silence = () => {
    if (voiceId && (talking || opening.current)) void api().mute(voiceId).catch(e => setError(userFacingError(e)))
  }
  const show = (next: Page) => {
    silence()
    setPage(next)
    setSaved(false)
    setJumping(false)
    setEditing(false)
    setLookup('')
    setReveal(false)
    void api().save(next.progress).catch(e => setError('进度未保存。' + userFacingError(e)))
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
    if (mounted.current) show(position({ book, data, index, progress }, index))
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
    if (hidden) { silence(); audio.stop(); setLookup(''); version.current++ }
  }, [hidden])
  const active = Boolean(chat.session) || chat.busy
  const stop = () => { version.current++; audio.stop() }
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
  useEffect(() => {
    if (voiceId) return api().onVoiceShortcut(id => { if (id === voiceId) void toggleVoice() })
  })
  const localAudio = (action: () => void) => {
    if (!voiceId) return action()
    const token = version.current
    void run(async () => {
      await api().mute(voiceId)
      if (token === version.current) action()
    })
  }
  const speak = (p: Page) => {
    audio.play(currentText(p), p.progress, () => {
      if (loop) speak(p)
      else if (mode === 'flow') move(p, 1, true)
    })
  }
  const jump = (p: Page, chapter: number, last = false, autoplay = false) => {
    stop()
    if (!p.book.chapters[chapter]) return
    silence()
    const token = version.current
    void run(async () => {
      const data = await api().chapter(p.book.id, chapter)
      if (token !== version.current) return
      const next = position({ ...p, data, progress: { ...p.progress, chapter } }, last ? data.sentences.length - 1 : 0)
      show(next)
      if (autoplay) speak(next)
    })
  }
  const move = (p: Page, delta: number, autoplay = false) => {
    const index = p.index + delta
    if (!p.data.sentences[index]) return jump(p, p.progress.chapter + delta, delta < 0, autoplay)
    stop()
    const next = position(p, index)
    show(next)
    if (autoplay) speak(next)
  }
  const play = () => {
    if (page && audio.status === 'idle') localAudio(() => speak(page))
    else audio.toggle()
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!page || busy || hidden || editing || lookup || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        (e.target as HTMLElement).closest('textarea,input,select,.bk-discussion') || !window.getSelection()?.isCollapsed) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') move(page, e.key === 'ArrowLeft' ? -1 : 1)
      else if (e.code === 'Space' && !e.repeat) play()
      else return
      e.preventDefault()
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
  const sentence = data.sentences[index]
  const text = currentText(page)
  const blind = mode === 'blind' && !reveal
  const current = { data, index, at: progress }
  const update = (patch: Partial<BookProgress>) => {
    stop()
    show({ ...page, progress: { ...progress, ...patch } })
  }
  const edit = (change: BookEdit) => void run(async () => {
    stop()
    const updated = await api().edit(progress, change)
    const chapters = book.chapters.map((c, i) => i === progress.chapter ? { ...c, count: updated.sentences.length } : c)
    show(position({ ...page, book: { ...book, chapters }, data: updated }, locate(updated, progress)))
  })
  const favorite = async (term?: string) => {
    await api().favorite(progress, term)
    if (!term) setSaved(true)
  }
  const select = (i: number, term?: string) => {
    if (busy) return
    if (i !== index) move(page, i - index)
    else if (term) stop()
    if (term) localAudio(() => setLookup(term))
  }
  return <section className="bk-reader">
    <header className="bk-top">
      <button disabled={active || busy} onClick={() => { stop(); setFocus(undefined); setPage(undefined); void run(async () => setLibrary(await api().list())) }}>← 书架</button>
      <strong title={book.title}>{book.title}</strong>
      <select aria-label="选择章节" disabled={busy} value={progress.chapter} onChange={e => jump(page, Number(e.target.value))}>
        {book.chapters.map((c, i) => <option key={i} value={i}>{i + 1} · {c.title}</option>)}
      </select>
      <select disabled={busy} aria-label="阅读模式" value={mode} onChange={e => { stop(); silence(); setMode(e.target.value); setLoop(false); setReveal(false); setLookup(''); setEditing(false) }}>
        <option value="read">逐句精读</option><option value="blind">先听后看</option><option value="flow">连续朗读</option>
      </select>
    </header>
    {notice}
    <div className="bk-body">
      <div className="bk-page">
        <div className="bk-location"><span>第 {progress.chapter + 1} 章 · 第 {sentence.paragraph + 1} 段</span>
          <progress max={data.sentences.length} value={index + 1}/>{jumping ?
            <input type="number" aria-label="跳到第几句" min={1} max={data.sentences.length} defaultValue={index + 1} autoFocus
              onFocus={e => e.target.select()} onBlur={() => setJumping(false)} onKeyDown={e => {
                if (e.key === 'Escape') setJumping(false)
                if (e.key === 'Enter' && e.currentTarget.checkValidity() && e.currentTarget.value) move(page, e.currentTarget.valueAsNumber - 1 - index)
              }}/> :
            <button title="点击输入句号，回车跳转" disabled={busy} onClick={() => { stop(); silence(); setJumping(true) }}>第 {index + 1} / {data.sentences.length} 句</button>}</div>
        <div className="bk-text" ref={scroll}>
          <div className="bk-lines" onClick={e => {
            const target = e.target as HTMLElement
            const unit = target.closest<HTMLElement>('[data-sentence]')
            if (unit && window.getSelection()?.isCollapsed) select(Number(unit.dataset.sentence), target.closest('.dict-inline-word')?.textContent ?? undefined)
          }} onMouseUp={e => {
            const phrase = readSelectedSelection(e.currentTarget, '[data-sentence]')
            if (phrase && phrase.text.length <= 120) select(Number(phrase.unit.dataset.sentence), phrase.text)
          }}>
            {blind ? <div className="bk-blind"><p>先听一句，再核对原文。</p><button className="sh-secondary" onClick={() => setReveal(true)}>显示原句</button></div> :
              mode === 'blind' ? <p lang="en">{bookLine(data, index, audio.active)}</p> :
              paragraphs.map(({ group, line }, p) => p !== sentence.paragraph ? line :
                <p key={p} lang="en">{group.map(i => bookLine(data, i, i === index ? audio.active : undefined))}</p>)}
          </div>
        </div>
        {voiceId && <div className="bk-voice">
          <span role="status">{syncing ? '正在同步第 ' + (index + 1) + ' 句…' : talking ? '● 麦克风已开启' : '已静音 · 第 ' + (index + 1) + ' 句'}</span>
          <button className="sh-primary" disabled={!talking && (working || chat.busy || !!lookup || jumping)}
            onClick={() => void toggleVoice()}>{syncing ? '取消开麦' : talking ? '静音' : '开麦讨论'} · {chat.microphone?.shortcut}</button>
          <button disabled={chat.busy} onClick={() => { stop(); void chat.end() }}>结束并保存</button>
        </div>}
        {!blind && <div className="bk-actions">
          <button disabled={busy || saved} onClick={() => void run(() => favorite())}>{saved ? '★ 已收藏' : '☆ 收藏原句'}</button>
          {!voiceId && <><button disabled={busy || active} onClick={() => { stop(); setEditing(!editing); setFocus(undefined) }}>调整分句</button>
          <button disabled={busy || active} className="bk-discuss" onClick={() => { stop(); setFocus(current); setEditing(false); setLookup('') }}>讨论这句 ↗</button>
          {chat.startVoice && <button className="bk-discuss" disabled={busy || active}
            title="启动后保持静音，开麦时将当前句和附近段落发给 ChatGPT"
            onClick={() => {
              stop(); setFocus(undefined); setEditing(false); setLookup('')
              void run(async () => {
                if (chat.ready) await chat.startVoice!(progress)
                else await window.speaksub.showConnectionPage()
              })
            }}>{chat.ready ? '开启语音陪读' : '连接 AI 语音'}</button>}</>}
        </div>}
        {editing && <div className="bk-edit">
          <textarea ref={split} readOnly aria-label="在分句位置点击" value={text}/>
          <div><button disabled={busy} onClick={() => edit(sentence.offset + data.paragraphs[sentence.paragraph].slice(sentence.offset, sentence.end).indexOf(text) + (split.current?.selectionStart ?? 0))}>在光标处分句</button>
            <button disabled={busy || data.sentences[index + 1]?.paragraph !== sentence.paragraph} onClick={() => edit('merge')}>与下句合并</button>
            <button disabled={busy} onClick={() => edit('reset')}>还原本段</button></div>
        </div>}
        <div className="bk-play">
          <button disabled={busy || !index && !progress.chapter} onClick={() => move(page, -1)}>← 上一句</button>
          <button className="sh-primary" disabled={busy} onClick={play}>{{ loading: '取消加载', idle: '▶ 播放', playing: 'Ⅱ 暂停', paused: '▶ 继续' }[audio.status]}</button>
          <button disabled={busy || index === data.sentences.length - 1 && progress.chapter === book.chapters.length - 1} onClick={() => move(page, 1)}>下一句 →</button>
        </div>
        <div className="bk-options">
          <label title="允许 Edge 在线准备当前句和后 3 句，按本书记住"><input type="checkbox" checked={!!progress.prefetch} disabled={busy}
            onChange={e => update({ prefetch: e.target.checked })}/> 在线预取 3 句</label>
          <button disabled={busy} onClick={() => localAudio(() => speak(page))}>↻ 重播</button>
          {mode !== 'flow' && <button disabled={busy} aria-pressed={loop} onClick={() => { stop(); setLoop(!loop) }}>循环{loop ? '开' : '关'}</button>}
          <select disabled={busy} aria-label="朗读速度" value={progress.rate} onChange={e => update({ rate: Number(e.target.value) })}>
            {[.6, .75, .8, .9, 1, 1.15, 1.25, 1.5].map(n => <option value={n} key={n}>{n}×</option>)}
          </select>
          <select disabled={busy} aria-label="朗读音色" value={progress.voice} onChange={e => update({ voice: e.target.value as BookProgress['voice'] })}>
            {bookVoices.map(v => <option key={v} value={v}>{v.startsWith('en-GB') ? '英音' : '美音'} · {v.slice(6, -6)}</option>)}
          </select>
        </div>
        <small className="bk-hint">{voiceId ? '开麦时同步当前句和附近段落 · 切句、查词或朗读时自动静音' : mode === 'flow' ? '播完自动进入下一句，按空格暂停。' : '点句选中，点高亮句内的词或划选短语查词 · 空格朗读，左右键切句'}</small>
      </div>
      {focus && <BookDiscussion chat={chat} focus={focus} current={current} close={() => setFocus(undefined)} refocus={() => setFocus(current)}/>}
    </div>
    {lookup && <DictionaryPopover key={lookup} query={lookup} sentence={text} favoriteTerm={lookup} onFavorite={favorite} onClose={() => setLookup('')} className="dictionary-floating"/>}
  </section>
}
