import { useEffect, useState } from 'react'
import type { PracticePreferences } from '../shared/practice-options'
import { buildPracticeStartPrompt } from '../shared/practice-start-prompt'
import { companionMaterial, companionModeLabels } from '../shared/trainer-companion'
import type { LearningCard } from '../shared/learning-notebook'
import { trainerSentenceGroups, type TrainerMaterial, type TrainerMode } from '../shared/trainer'
import { buildReviewPrompt, reviewRequestPrompt } from '../shared/review-prompt'

const sampleMaterial: TrainerMaterial = {
  id: '00000000-0000-4000-8000-000000000001', title: '示例材料（仅用于预览）', kind: 'text', offset: 0, createdAt: '', updatedAt: '',
  sentences: [{ id: '00000000-0000-4000-8000-000000000002', text: 'You make time for the things that matter.' }, { id: '00000000-0000-4000-8000-000000000003', text: 'Start with one small change today.' }],
  progress: { mode: 'listen', index: 0, rate: 1, loop: false, accent: 'en-US', voice: 'en-US-AvaNeural' }
}
const sampleCard: LearningCard = {
  id: '00000000-0000-4000-8000-000000000004', title: 'make time', kind: 'expression', goal: '用自己的生活例子表达安排时间', explanation: '抽出时间', personal: '', example: 'I make time for reading.', question: 'What do you make time for?', examplePinned: false,
  createdAt: '', updatedAt: '', status: 'learning', nextReviewAt: '', intervalDays: 0, repetitions: 0, revision: 0
}
const steps = { practice: 'AI 对话 · 开始练习', 'video-start': '视频陪练 · 开启聊天', 'video-context': '视频陪练 · 聊当前句', cards: '重点卡片 · 开始练习', review: '结束／重新生成复盘', 'card-review': '重点卡片 · 复盘与更新' } as const
type Step = keyof typeof steps

export function PromptFlowPreview({ preferences }: { preferences: PracticePreferences }) {
  const [step, setStep] = useState<Step>('video-start'), [mode, setMode] = useState<TrainerMode>('listen')
  const [materials, setMaterials] = useState<TrainerMaterial[]>([]), [materialId, setMaterialId] = useState(sampleMaterial.id), [index, setIndex] = useState(0)
  const [cards, setCards] = useState<LearningCard[]>([]), [cardId, setCardId] = useState(sampleCard.id), [minutes, setMinutes] = useState<3 | 8 | 15>(8), [theme, setTheme] = useState(''), [interests, setInterests] = useState('')
  const [activity, setActivity] = useState(preferences.activity), [strength, setStrength] = useState<'light' | 'normal'>('light'), [loadError, setLoadError] = useState('')
  useEffect(() => {
    let active = true
    if (step.startsWith('video')) {
      const request = window.speaksub.trainer?.list?.()
      if (request) void request.then(data => { if (active) setMaterials(data.materials) }).catch(() => { if (active) setLoadError('未能读取材料列表，仍可用示例预览。') })
    } else if (step === 'cards' || step === 'card-review') {
      const request = window.speaksub.getLearningNotebook?.()
      if (request) void request.then(data => { if (active) { setCards(data.cards); setInterests(data.interests) } }).catch(() => { if (active) setLoadError('未能读取卡片列表，仍可用示例预览。') })
    }
    return () => { active = false }
  }, [step])
  const material = materials.find(item => item.id === materialId) ?? sampleMaterial
  const sentenceGroups = trainerSentenceGroups(material.sentences)
  const sentenceIndex = Math.min(index, sentenceGroups.length - 1)
  const card = cards.find(item => item.id === cardId) ?? sampleCard
  let value = '', error = ''
  try {
    if (step === 'practice' || step === 'cards') {
      value = buildPracticeStartPrompt({ ...preferences, activity }, step === 'cards' ? { cards: [card], request: { cardIds: [card.id], minutes, theme }, interests } : undefined)
    } else if (step.startsWith('video')) {
      if (step === 'video-context' && mode === 'flow') throw new Error('整篇陪练开场已提供全文，界面不提供“聊当前句”。切句和继续语音不会重发全文。')
      value = companionMaterial(material, sentenceGroups[sentenceIndex].chunks[0].id, mode, step === 'video-start', preferences.promptOverrides).prompt
    }
    else value = reviewRequestPrompt(buildReviewPrompt({ transcript: '### Me at 示例时间\n\nI make time for reading.', strength, cardContext: step === 'card-review' ? { cards: [card], turns: [{ speaker: 'user', text: 'I make time for reading.' }] } : undefined }, preferences.promptOverrides), '预览请求ID')
  } catch (e) { error = e instanceof Error ? e.message : String(e) }
  return <div className="sh-prompt-flow-preview">
    <label className="sh-prompt-selector">预览发送步骤<select value={step} onChange={e => { setStep(e.target.value as Step); setLoadError('') }}>{Object.entries(steps).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    <p>这是发送前预览，不会开始聊天或发送消息。视频可选择已导入材料，卡片可选择已保存卡片；复盘使用明确标注的示例对话，真实发送时替换为实际记录、收藏及请求 ID。</p>
    {step.startsWith('video') && <div className="sh-prompt-preview-fields">
      <label className="sh-prompt-selector">预览视频材料<select value={material.id} onChange={e => { setMaterialId(e.target.value); setIndex(0) }}><option value={sampleMaterial.id}>{sampleMaterial.title}</option>{materials.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <label className="sh-prompt-selector">本次固定陪练方式<select value={mode} onChange={e => setMode(e.target.value as TrainerMode)}>{Object.entries(companionModeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label className="sh-prompt-selector">预览学习句子<select value={sentenceIndex} onChange={e => setIndex(Number(e.target.value))}>{sentenceGroups.map((group, i) => <option key={group.chunks[0].id} value={i}>第 {i + 1} / {sentenceGroups.length} 句 · {group.text.slice(0, 40)}</option>)}</select></label>
    </div>}
    {(step === 'cards' || step === 'card-review') && <label className="sh-prompt-selector">预览卡片<select value={card.id} onChange={e => setCardId(e.target.value)}><option value={sampleCard.id}>示例卡片 · make time</option>{cards.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>}
    {(step === 'practice' || step === 'cards') && <label className="sh-prompt-selector">预览练习场景<select value={activity} onChange={e => setActivity(e.target.value as PracticePreferences['activity'])}><option value="daily">随便聊聊</option><option value="debate">来场小辩论</option><option value="custom">主题或材料</option></select></label>}
    {step === 'cards' && <div className="sh-prompt-preview-fields"><label className="sh-prompt-selector">预览时间预算<select value={minutes} onChange={e => setMinutes(Number(e.target.value) as 3 | 8 | 15)}>{[3, 8, 15].map(n => <option key={n} value={n}>{n} 分钟</option>)}</select></label><label className="sh-prompt-selector">预览主题偏好<input value={theme} maxLength={500} onChange={e => setTheme(e.target.value)}/></label></div>}
    {(step === 'review' || step === 'card-review') && <label className="sh-prompt-selector">预览纠错范围<select value={strength} onChange={e => setStrength(e.target.value as 'light' | 'normal')}><option value="light">只纠正影响理解的问题（视频陪练默认）</option><option value="normal">兼顾更自然的表达</option></select></label>}
    {step === 'video-context' && <p>开场一次提供编号全文。切句时在同一聊天补充进度提示，保留语音和聊天记录；聚焦句未改变时不重复发送。暂停后继续语音也会检查最终学习位置。</p>}
    {loadError && <p role="status">{loadError}</p>}
    {error ? <p role="status">{error}</p> : <><label className="sh-prompt-editor-heading" htmlFor="flow-prompt-preview">该步骤完整提示词</label><textarea id="flow-prompt-preview" aria-label="该步骤完整提示词" className="sh-prompt-editor" readOnly value={value} spellCheck={false}/></>}
  </div>
}
