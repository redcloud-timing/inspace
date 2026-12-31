import { useEffect, useState } from 'react'
import { trainerSentenceGroups, trainerSentenceNumber, type TrainerLibrary } from '../shared/trainer'
import { localDateKey } from '../shared/learning-notebook'
import './trainer.css'

export function TrainerReview({ date, onOpen }: { date: string; onOpen?: (id: string, sentenceId?: string) => void }) {
  const [data, setData] = useState<TrainerLibrary>(), [error, setError] = useState(''), [all, setAll] = useState(false)
  useEffect(() => {
    let disposed = false
    void window.speaksub.trainer.list().then(value => { if (!disposed) setData(value) }).catch(e => { if (!disposed) setError(String(e)) })
    return () => { disposed = true }
  }, [])
  const attempts = data?.attempts.filter(a => all || (a.calendar?.date ?? localDateKey(a.at)) === date) ?? []
  const materials = data?.materials.filter(m => all || localDateKey(m.updatedAt) === date || attempts.some(a => a.materialId === m.id)) ?? []
  return <section className="vt-panel"><div className="vt-row"><h2>视频口语 · 训练回顾</h2><button className="lc-text-button" onClick={() => setAll(!all)}>{all ? '只看所选日期' : '查看全部材料'}</button></div><p>{all ? '全部训练记录' : date} · {attempts.length} 次听写 / 跟读。播放与浏览进度单独保留，不计作评测。</p>{error && <p role="alert">{error}</p>}{!materials.length && <p>这一天还没有视频口语训练记录。</p>}{materials.map(m => { const groups = trainerSentenceGroups(m.sentences); return <article key={m.id} className="vt-review-record"><small>{m.kind === 'video' ? '视频原声' : '文本 / 文档'} · {groups.length} 句 · 上次练到第 {trainerSentenceNumber(m.sentences, m.progress.index)} 句</small><h3>{m.title}</h3><button className="lc-secondary" onClick={() => onOpen?.(m.id)}>继续练习 →</button><details><summary>查看听写与跟读结果</summary>{attempts.filter(a => a.materialId === m.id).slice().reverse().map(a => <article key={a.id}><p>{groups.find(g => g.chunks.some(c => c.id === a.sentenceId))?.text ?? m.sentences.find(s => s.id === a.sentenceId)?.text}</p><small>{new Date(a.at).toLocaleString('zh-CN')} · {a.engine === 'azure' ? 'Azure 发音评测' : a.engine === 'whisper' ? '跟读文字匹配（非发音评分）' : '听写匹配'} · {a.score}{a.engine === 'azure' ? ' 分' : '%'}</small><p>{a.text}</p>{a.assessment?.scores && <small>{Object.entries(a.assessment.scores).map(([name, score]) => `${({ pronunciation: '发音综合', accuracy: '准确度', fluency: '流利度', completeness: '完整度', prosody: '韵律' } as Record<string, string>)[name] ?? name} ${score ?? '—'}`).join(' · ')}</small>}<button className="lc-text-button" onClick={() => onOpen?.(m.id, a.sentenceId)}>回到这一句</button></article>)}</details></article>})}</section>
}
