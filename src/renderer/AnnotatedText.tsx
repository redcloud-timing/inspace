import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { annotationSentences, annotationWords, selectedAnnotation, type AnnotationSource } from '../shared/text-annotation'
import { userFacingError } from '../shared/user-facing-error'
import './text-annotation.css'

export function AnnotatedText({ text, source, children, disabled = false, onStart }: {
  text: string; source: AnnotationSource; children?: ReactNode; disabled?: boolean; onStart?: () => void
}) {
  const [active, setActive] = useState(false), [words, setWords] = useState<number[]>([]), [whole, setWhole] = useState(false)
  const [note, setNote] = useState(''), [error, setError] = useState(''), [saving, setSaving] = useState(false), [saved, setSaved] = useState(false)
  const working = useRef(false), version = useRef(0)
  const identity = JSON.stringify(source)
  useEffect(() => {
    version.current++; setActive(false); setWords([]); setWhole(false); setNote(''); setError(''); setSaved(false); setSaving(false)
    return () => { version.current++ }
  }, [text, identity, disabled])
  const tokens = useMemo(() => active ? annotationWords(text) : [], [text, active])
  const sentences = useMemo(() => active ? annotationSentences(text) : [], [text, active])
  let preview = '', selectionError = ''
  if (words.length) { try { preview = selectedAnnotation(text, words, whole).title } catch (e) { selectionError = userFacingError(e) } }
  const toggle = (i: number) => { setWhole(false); setSaved(false); setError(''); setWords(current => current.includes(i) ? current.filter(w => w !== i) : [...current, i]) }
  const save = async () => {
    if (working.current || !preview || selectionError) return
    const token = version.current
    working.current = true; setSaving(true); setError('')
    try {
      await window.speaksub.saveTextAnnotation({ source, sourceText: text, words, wholeSentence: whole, annotation: note })
      if (token === version.current) { setSaved(true); setActive(false); setWords([]); setNote('') }
    } catch (e) { if (token === version.current) setError(userFacingError(e, '批注保存失败，请重试。')) }
    finally { working.current = false; if (token === version.current) setSaving(false) }
  }
  let cursor = 0
  const selectable = tokens.map((word, i) => {
    const gap = text.slice(cursor, word.start); cursor = word.end
    return <span key={i}>{gap}<button type="button" className="annotation-word" aria-pressed={words.includes(i)} disabled={saving} onClick={() => toggle(i)}>{word.text}</button></span>
  })
  return <span className={`annotated-text${active ? ' is-annotating' : ''}`} data-subtitle-interactive onPointerDown={e => { if (active) e.stopPropagation() }}>
    <span className="annotation-body">{active ? <>{selectable}{text.slice(cursor)}</> : children ?? text}</span>
    {!disabled && !active && <button type="button" className="annotation-toggle" aria-label="批注词句" onClick={e => { e.stopPropagation(); onStart?.(); setActive(true); setSaved(false); setError('') }}>批注</button>}
    {saved && <span className="annotation-saved" role="status">已收藏</span>}
    {active && <span className="annotation-editor" role="group" aria-label="词句批注" onClick={e => e.stopPropagation()}>
      <span className="annotation-actions"><span className="annotation-sentences">{sentences.map((s, i) => <button type="button" disabled={saving} key={s.start} aria-label={`选择第 ${i + 1} 句`} onClick={() => { setWords(s.words); setWhole(true); setSaved(false); setError('') }}>{sentences.length === 1 ? '选整句' : `第 ${i + 1} 句`}</button>)}</span><button type="button" disabled={saving} onClick={() => { setWords([]); setWhole(false); setError('') }}>清空</button><button type="button" disabled={saving} onClick={() => { setActive(false); setWords([]); setWhole(false); setNote(''); setError('') }}>取消</button></span>
      <span className="annotation-preview">{preview || (selectionError ? '' : '点击原文中的词，可多选')}</span>
      <label className="annotation-note">批注<textarea aria-label="批注内容" placeholder="写下自己的理解（可不填）" maxLength={2000} value={note} disabled={saving} onChange={e => setNote(e.target.value)}/></label>
      {(error || selectionError) && <span className="annotation-error" role="alert">{error || selectionError}</span>}
      <span className="annotation-actions"><button type="button" className="annotation-save" disabled={saving || !preview || Boolean(selectionError)} onClick={() => void save()}>{saving ? '保存中…' : '保存收藏'}</button></span>
    </span>}
  </span>
}
