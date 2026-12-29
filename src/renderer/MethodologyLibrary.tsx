import { useEffect, useRef, useState } from 'react'
import { methodCategories, saveMethodSchema, type MethodArticle, type MethodLibrary, type SaveMethodInput } from '../shared/methodology'
import { userFacingError } from '../shared/user-facing-error'
import './methodology.css'

function ArticleBody({ body }: { body: string }) {
  return <div className="ml-body">{body.split(/\n\s*\n/).map((block, index) => block.startsWith('## ') ? <div key={index}>{block.split('\n').map((line, i) => i === 0 ? <h2 key={i}>{line.slice(3)}</h2> : <p key={i}>{line}</p>)}</div> : <p key={index}>{block}</p>)}</div>
}

function MethodEditor({ article, busy, onSave, onCancel }: { article?: MethodArticle; busy: boolean; onSave: (input: SaveMethodInput) => void; onCancel: () => void }) {
  const [form, setForm] = useState({ title: article?.title ?? '', category: article?.category ?? methodCategories[0], summary: article?.summary ?? '', body: article?.body ?? '', sourceTitle: article?.sources[0]?.title ?? '', url: article?.sources[0]?.url ?? '' })
  const [error, setError] = useState('')
  return <form className="ml-editor" aria-label="方法文章编辑" onSubmit={event => {
    event.preventDefault()
    const result = saveMethodSchema.safeParse({ title: form.title, category: form.category, summary: form.summary, body: form.body, sources: form.url.trim() ? [{ title: form.sourceTitle.trim() || '原文链接', url: form.url.trim() }] : [], ...(article ? { id: article.id, revision: article.revision } : {}) })
    if (!result.success) { setError(result.error.issues[0].message); return }
    setError(''); onSave(result.data)
  }}>
    <p className="ml-hint">遇到有启发的方法，留下链接、内容或自己的整理。只存链接也可以，网页正文不会自动抓取。</p>
    {error && <p className="ml-error" role="alert">{error}</p>}
    <label>文章标题<input autoFocus required maxLength={160} value={form.title} onChange={event => setForm({ ...form, title: event.target.value })} placeholder="例如：一段让我听懂连读的方法"/></label>
    <label>主题分类<select value={form.category} onChange={event => setForm({ ...form, category: event.target.value as MethodArticle['category'] })}>{methodCategories.map(category => <option key={category}>{category}</option>)}</select></label>
    <label>一句话提醒<textarea maxLength={400} value={form.summary} onChange={event => setForm({ ...form, summary: event.target.value })} placeholder="这篇方法最值得提醒我的是什么？"/></label>
    <div className="ml-source-fields"><label>原文链接<input type="url" maxLength={4000} value={form.url} onChange={event => setForm({ ...form, url: event.target.value })} placeholder="https://…"/></label><label>来源名称<input maxLength={250} value={form.sourceTitle} onChange={event => setForm({ ...form, sourceTitle: event.target.value })} placeholder="作者或网站，可留空"/></label></div>
    <label>文章内容或我的整理<textarea className="ml-body-editor" maxLength={50000} value={form.body} onChange={event => setForm({ ...form, body: event.target.value })} placeholder={'可以粘贴文章、整理要点，或写下具体练习步骤。\n用 ## 小标题 分段也可以。'}/></label>
    <footer><button type="button" className="sh-secondary" disabled={busy} onClick={onCancel}>取消</button><button className="sh-primary" disabled={busy}>{busy ? '正在保存…' : '保存方法'}</button></footer>
  </form>
}

function MethodReader({ article, busy, onAnnotate, onEdit, onRemove, onOpenSource }: { article: MethodArticle; busy: boolean; onAnnotate: (notes: string, pinned: boolean) => void; onEdit: () => void; onRemove: () => void; onOpenSource: (url: string) => void }) {
  const [notes, setNotes] = useState(article.notes)
  const [confirmRemove, setConfirmRemove] = useState(false)
  useEffect(() => { setNotes(article.notes) }, [article.id, article.notes])
  const dirty = notes !== article.notes
  return <article className="ml-reader">
    <header><div className="ml-meta"><span>{article.category}</span><span>{article.origin === 'builtin' ? '资料整理' : '自己添加'}</span><span>{article.origin === 'builtin' ? '查阅' : '更新'}于 {new Date(article.updatedAt).toLocaleDateString('zh-CN')}</span></div><h1>{article.title}</h1>{article.summary && <p className="ml-lead">{article.summary}</p>}<div className="ml-reader-actions"><button className="sh-secondary" disabled={busy} aria-pressed={article.pinned} onClick={() => onAnnotate(notes, !article.pinned)}>{article.pinned ? '取消置顶' : '置顶提醒'}</button>{article.origin === 'personal' && <><button className="sh-link" disabled={busy || dirty} title={dirty ? '请先保存心得' : undefined} onClick={onEdit}>编辑文章</button><button className="sh-link" disabled={busy} onClick={() => setConfirmRemove(true)}>移除文章</button></>}</div></header>
    {confirmRemove && <div className="ml-remove" role="group" aria-label="确认移除文章"><p>移除这篇文章及其心得？</p><button className="sh-secondary" disabled={busy} onClick={() => setConfirmRemove(false)}>保留文章</button><button className="sh-secondary" disabled={busy} onClick={onRemove}>确认移除</button></div>}
    {article.body ? <ArticleBody body={article.body}/> : <p className="ml-hint">这篇方法保存了原文链接，可以打开来源阅读，或编辑补充自己的整理。</p>}
    <section className="ml-sources" aria-label="文章来源"><h2>来源与延伸阅读</h2>{article.origin === 'builtin' && <p>以上为中文整理与实践建议，并非原文全文翻译；练习步骤中的编辑方案不代表研究已验证该具体组合。</p>}{article.sources.length ? article.sources.map(source => <button key={source.url} className="ml-source-link" onClick={() => onOpenSource(source.url)}><strong>{source.title} ↗</strong><small>{new URL(source.url).hostname}</small></button>) : <p>自己记录的方法，尚未添加外部来源。</p>}</section>
    <section className="ml-notes"><h2>我的心得与尝试</h2><p>准备怎样做？试过以后，哪些有效、哪些需要调整？</p><label><span className="sh-sr-only">我的心得与尝试</span><textarea maxLength={10000} value={notes} onChange={event => setNotes(event.target.value)} placeholder="把方法变成一个属于自己的行动…"/></label><div><small role="status">{dirty ? '心得尚未保存' : article.notes ? '心得已保存' : '可以先记一句话'}</small><button className="sh-primary" disabled={busy || !dirty} onClick={() => onAnnotate(notes, article.pinned)}>保存心得</button></div></section>
  </article>
}

export function MethodologyLibrary() {
  const [library, setLibrary] = useState<MethodLibrary>()
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [editor, setEditor] = useState<{ article?: MethodArticle }>()
  const [query, setQuery] = useState(''); const [category, setCategory] = useState('全部'); const [scope, setScope] = useState('全部')
  const working = useRef(false)
  useEffect(() => {
    let disposed = false
    window.speaksub.methodology.list().then(value => { if (!disposed) setLibrary(value) }).catch(reason => { if (!disposed) setError(userFacingError(reason)) })
    return () => { disposed = true }
  }, [])
  const perform = async (work: () => Promise<void>) => {
    if (working.current) return
    working.current = true; setBusy(true); setError(''); setNotice('')
    try { await work() } catch (reason) { setError(userFacingError(reason)) } finally { working.current = false; setBusy(false) }
  }
  const update = (article: MethodArticle) => setLibrary(current => current ? { ...current, articles: current.articles.some(item => item.id === article.id) ? current.articles.map(item => item.id === article.id ? article : item) : [...current.articles, article] } : current)
  const article = library?.articles.find(item => item.id === selected)
  const shown = (library?.articles ?? []).filter(item => (category === '全部' || item.category === category) && (scope === '全部' || (scope === '置顶提醒' ? item.pinned : item.origin === 'personal')) && `${item.title} ${item.summary} ${item.body} ${item.notes} ${item.sources.map(source => source.title).join(' ')}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(b.origin === 'personal') - Number(a.origin === 'personal') || (a.origin === 'personal' && b.origin === 'personal' ? b.updatedAt.localeCompare(a.updatedAt) : 0))
  return <section className="ml-root">
    {(article || editor) && <button className="sh-link ml-back" disabled={busy} onClick={() => { setSelected(undefined); setEditor(undefined); setNotice(''); setError('') }}>← 返回学习方法</button>}
    {error && <div className="ml-error" role="alert">{error}<button className="sh-link" disabled={busy} onClick={() => void perform(async () => { setLibrary(await window.speaksub.methodology.list()) })}>重新加载</button></div>}
    {notice && <p className="ml-notice" role="status">{notice}</p>}{library?.warnings.map(warning => <p key={warning} className="ml-error">{warning}</p>)}
    {editor ? <><header className="sh-page-heading"><div><span className="sh-eyebrow">留住一个好方法</span><h1>{editor.article ? '编辑我的方法' : '添加学习方法'}</h1></div></header><MethodEditor key={editor.article?.id ?? 'new'} article={editor.article} busy={busy} onCancel={() => setEditor(undefined)} onSave={input => void perform(async () => { const saved = await window.speaksub.methodology.save(input); update(saved); setSelected(saved.id); setEditor(undefined); setNotice('方法已保存。') })}/></>
      : article ? <MethodReader key={article.id} article={article} busy={busy} onEdit={() => setEditor({ article })} onRemove={() => void perform(async () => { await window.speaksub.methodology.remove(article.id, article.revision); setLibrary(current => current ? { ...current, articles: current.articles.filter(item => item.id !== article.id) } : current); setSelected(undefined); setNotice('文章已移除。') })} onAnnotate={(notes, pinned) => void perform(async () => { update(await window.speaksub.methodology.annotate(article.id, { notes, pinned, revision: article.revision })); setNotice('提醒与心得已保存。') })} onOpenSource={url => void perform(async () => { await window.speaksub.methodology.openSource(url) })}/>
      : <><header className="sh-page-heading"><div><span className="sh-eyebrow">学习方法 · 常看常试</span><h1>方法要记得，也要试过。</h1><p>查阅一种方法，做一次小尝试。遇到好文章，也把它留在这里。</p></div><button className="sh-primary" disabled={!library || busy} onClick={() => setEditor({})}>＋ 添加方法</button></header>
        <aside className="ml-reminder"><span aria-hidden="true">◇</span><div><strong>先挑一个今天用得上的方法。</strong><p>想起来再核对，理解以后再使用。把最有帮助的文章置顶，随时回来提醒自己。</p></div></aside>
        <div className="ml-tools"><label><span className="sh-sr-only">搜索学习方法</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索文章、来源或我的心得…"/></label><select aria-label="筛选方法来源" value={scope} onChange={event => setScope(event.target.value)}>{['全部', '置顶提醒', '自己添加'].map(value => <option key={value}>{value}</option>)}</select></div>
        <nav className="ml-categories" aria-label="方法主题">{['全部', ...methodCategories].map(value => <button key={value} aria-pressed={category === value} onClick={() => setCategory(value)}>{value}</button>)}</nav>
        <p className="ml-count">{library ? `${shown.length} 篇方法 · 可离线阅读已保存的内容` : '正在打开方法库…'}</p>
        <div className="ml-grid">{shown.map(item => <button key={item.id} className="ml-tile" onClick={() => { setSelected(item.id); setNotice('') }}><div><span>{item.category}</span><small>{item.pinned ? '已置顶' : item.origin === 'personal' ? '自己添加' : '资料整理'}</small></div><h2>{item.title}</h2><p>{item.summary || '打开看看这篇方法，以及自己的学习尝试。'}</p><footer><span>{item.sources[0]?.title ?? '我的记录'}</span><span>阅读 →</span></footer></button>)}</div>
        {library && !shown.length && <div className="ml-empty"><h2>没有匹配的方法</h2><p>可以换个关键词、分类，或添加自己发现的好方法。</p></div>}
      </>}
  </section>
}
