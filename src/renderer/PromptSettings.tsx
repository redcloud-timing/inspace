import { useState } from 'react'
import { buildCoachingPrompt, coachingOptions, coachingSummary, defaultBasePrompt, type PracticePreferences } from '../shared/practice-options'
import { defaultPromptTemplates, promptTemplateMaxLength, type PromptTemplateKey } from '../shared/prompt-templates'
import { PromptFlowPreview } from './PromptFlowPreview'
import { cardReviewOutputContract, numberedReviewContract, reviewOutputContract, reviewRequestPrompt, transcriptReviewContract } from '../shared/review-prompt'
import { buildLegacyPracticePrompt, legacyPracticePrompts } from '../shared/legacy-practice-prompt'
import { companionFlowRules, companionPositionRules } from '../shared/trainer-companion'

const scenes = { daily: '随便聊聊', debate: '来场小辩论', custom: '主题或材料' } as const
const sceneEntries = Object.entries(scenes).map(([key, label]) => ({ key: `scene.${key}` as PromptTemplateKey, label }))
const coachingEntries = Object.entries(coachingOptions).flatMap(([group, option]) => Object.entries(option.choices).map(([key, label]) => ({ key: `${group}.${key}` as PromptTemplateKey, label: `${option.label} · ${label}` })))
const reviewEntries: Array<{ key: PromptTemplateKey; label: string }> = [
  { key: 'review.general', label: '复盘总体要求' }, { key: 'review.scopeLight', label: '只纠正影响理解的问题' },
  { key: 'review.scopeNormal', label: '兼顾更自然的表达' }, { key: 'review.sentences', label: '收藏句子分析' }, { key: 'review.assessment', label: '能力评估' }
]
const videoEntries: Array<{ key: PromptTemplateKey; label: string }> = [
  { key: 'video.start', label: '开启聊天 · 陪练角色' }, { key: 'video.context', label: '聊当前句 · 接续原聊天' },
  { key: 'video.general', label: '开启聊天 · 视频通用交流要求' }, { key: 'video.blind', label: '盲听听写 · 陪练方式' },
  { key: 'video.listen', label: '精听 · 陪练方式' }, { key: 'video.shadow', label: '录音跟读 · 陪练方式' }, { key: 'video.flow', label: '整篇连读 · 陪练方式' },
  { key: 'video.opening', label: '开启聊天 · 开场引导' }, { key: 'video.followup', label: '聊当前句 · 接话引导' }, { key: 'video.materialRules', label: '开启聊天 · 学习资料说明' }
]
const bookEntries: Array<{ key: PromptTemplateKey; label: string }> = [
  { key: 'book.voice', label: '语音陪读 · 会话要求' }
]
const cardEntries: Array<{ key: PromptTemplateKey; label: string }> = [
  { key: 'cards.general', label: '开始卡片练习 · 角色与优先级' }, { key: 'cards.pacing', label: '开始卡片练习 · 时间与主题' },
  { key: 'cards.hints', label: '卡片练习 · 提问与提示' }, { key: 'cards.practice', label: '卡片练习 · 各类卡片练法' },
  { key: 'cards.finish', label: '卡片练习 · 巩固与收尾' }, { key: 'cards.materialRules', label: '卡片练习 · 资料与生活联系说明' }
]
const cardReviewEntries: Array<{ key: PromptTemplateKey; label: string }> = [
  { key: 'review.cardsScope', label: '卡片复盘 · 更新范围' }, { key: 'review.cardsObservation', label: '卡片复盘 · 独立使用与提示判定' }, { key: 'review.cardsEvidence', label: '卡片复盘 · 引用依据与个人信息' }
]

function PromptContracts() {
  const contracts = { video: companionPositionRules, flow: companionFlowRules, review: reviewOutputContract, cards: cardReviewOutputContract, numbered: numberedReviewContract, transcript: transcriptReviewContract, request: reviewRequestPrompt('【前面是所选复盘模板和实际记录】', '预览请求ID') }
  const labels = { video: '视频句子定位与原文范围', flow: '整篇陪练的原文说明', review: '复盘结果格式', cards: '卡片更新结果格式', numbered: '卡片复盘的编号引用', transcript: '普通复盘的记录说明', request: '网页复盘请求标记与外层格式' }
  const [selected, setSelected] = useState<keyof typeof contracts>('review'), [topic, setTopic] = useState('日常聊天'), [strength, setStrength] = useState<'light' | 'normal' | 'strict'>('light'), [level, setLevel] = useState(''), [focus, setFocus] = useState('')
  return <>
    <details className="sh-prompt-group"><summary>程序自动补充的规则（只读）</summary><div className="sh-prompt-group-body"><p>这些规则也会发送给 AI，用于视频句子定位、匹配当前复盘、读取结果和保存卡片。完整流程预览会按步骤把它们拼入。</p><label className="sh-prompt-selector">选择自动补充规则<select value={selected} onChange={e => setSelected(e.target.value as keyof typeof contracts)}>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label><textarea className="sh-prompt-editor" aria-label="自动补充规则全文" readOnly value={contracts[selected]}/></div></details>
    <details className="sh-prompt-group"><summary>旧入口备用提示词（当前界面不使用）</summary><div className="sh-prompt-group-body"><p>仅供兼容未附带完整提示词的旧入口。当前 AI 对话、视频和卡片入口都会发送上面配置的模板，不会调用这里。</p><div className="sh-prompt-preview-fields"><label className="sh-prompt-selector">备用场景<select value={topic} onChange={e => setTopic(e.target.value)}>{Object.keys(legacyPracticePrompts).map(key => <option key={key}>{key}</option>)}</select></label><label className="sh-prompt-selector">备用纠错程度<select value={strength} onChange={e => setStrength(e.target.value as typeof strength)}><option value="light">轻量</option><option value="normal">普通</option><option value="strict">严格</option></select></label><label className="sh-prompt-selector">备用语言等级<select value={level} onChange={e => setLevel(e.target.value)}><option value="">按回答调整</option>{['A1', 'A2', 'B1', 'B2', 'C1'].map(value => <option key={value}>{value}</option>)}</select></label><label className="sh-prompt-selector">备用练习重点<input value={focus} maxLength={2000} onChange={e => setFocus(e.target.value)}/></label></div><textarea className="sh-prompt-editor" aria-label="旧入口备用提示词全文" readOnly value={buildLegacyPracticePrompt({ topic, correctionStrength: strength, level: level || undefined, focus })}/></div></details>
  </>
}

type PromptChanges = Partial<Pick<PracticePreferences, 'basePrompt' | 'promptOverrides'>>

function PromptEditor({ id, label, value, defaultValue, disabled, onChange, onReset, base = false }: {
  id: string; label: string; value: string; defaultValue: string; disabled: boolean
  onChange: (value: string) => void; onReset: () => void; base?: boolean
}) {
  const [large, setLarge] = useState(false)
  return <>
    <div className="sh-prompt-editor-heading"><label htmlFor={id}>{label}</label><button type="button" className="sh-link" aria-pressed={large} onClick={() => setLarge(value => !value)}>{large ? '缩小编辑区' : '放大编辑区'}</button></div>
    <textarea id={id} className="sh-prompt-editor" aria-describedby={`${id}-help`} value={value} maxLength={promptTemplateMaxLength} disabled={disabled} style={{ height: large ? 'min(52vh, 480px)' : '160px' }} onChange={event => onChange(event.target.value)} spellCheck={false}/>
    <div className="sh-prompt-footer"><small id={`${id}-help`}>自动保存 · 留空使用默认 · 可拖动右下角调整高度</small><small>{value.length.toLocaleString()} / {promptTemplateMaxLength.toLocaleString()}</small></div>
    <div className="sh-prompt-actions"><button type="button" className="sh-secondary" disabled={disabled || value === defaultValue} onClick={onReset}>{base ? '恢复默认提示词' : '恢复此项默认'}</button></div>
  </>
}

function TemplateGroup({ id, title, description, entries, preferences, onChange, disabled }: {
  id: string; title: string; description: string; entries: Array<{ key: PromptTemplateKey; label: string }>
  preferences: PracticePreferences; onChange: (changes: PromptChanges) => void; disabled: boolean
}) {
  const [selected, setSelected] = useState(entries[0].key)
  const entry = entries.find(item => item.key === selected)!
  const overrides = preferences.promptOverrides ?? {}
  return <details className="sh-prompt-group">
    <summary>{title}<small>{entries.length} 项</small></summary>
    <div className="sh-prompt-group-body"><p>{description}</p>
      <label className="sh-prompt-selector">选择{title}<select value={selected} onChange={event => setSelected(event.target.value as PromptTemplateKey)}>{entries.map(item => <option key={item.key} value={item.key}>{item.label}{overrides[item.key]?.trim() && overrides[item.key] !== defaultPromptTemplates[item.key] ? '（已自定义）' : ''}</option>)}</select></label>
      <PromptEditor key={selected} id={`prompt-${id}`} label={`${entry.label}提示词`} value={overrides[selected] ?? defaultPromptTemplates[selected]} defaultValue={defaultPromptTemplates[selected]} disabled={disabled} onChange={value => onChange({ promptOverrides: { ...overrides, [selected]: value } })} onReset={() => { const next = { ...overrides }; delete next[selected]; onChange({ promptOverrides: next }) }}/>
    </div>
  </details>
}

export function PromptSettings({ preferences, onChange, disabled }: {
  preferences: PracticePreferences; onChange: (changes: PromptChanges) => void; disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [level, setLevel] = useState<'basic' | 'practice' | 'video' | 'book' | 'cards' | 'advanced' | 'flow'>('basic')
  const [preview, setPreview] = useState(false)
  const [previewActivity, setPreviewActivity] = useState(preferences.activity)
  const customized = Boolean(preferences.basePrompt.trim() && preferences.basePrompt !== defaultBasePrompt) || Object.entries(preferences.promptOverrides ?? {}).some(([key, value]) => value?.trim() && value !== defaultPromptTemplates[key as PromptTemplateKey])
  const missingMaterial = previewActivity === 'custom' && !preferences.content.trim()

  return <section className="sh-settings-panel sh-prompt-settings">
    <button type="button" className="sh-prompt-toggle" aria-expanded={open} aria-controls="prompt-settings-body" onClick={() => setOpen(value => !value)}>
      <span><strong>提示词设置</strong><small>AI 对话 · 视频陪练 · 书籍精读 · 重点卡片 · 复盘{customized ? ' · 已自定义' : ''}</small></span>
      <span>{open ? '收起 −' : '展开 ＋'}</span>
    </button>
    {open && <div id="prompt-settings-body" className="sh-prompt-body">
      <p>可以直接用中文写要求，每项独立自动保存。修改用于下一次发送；已发送的聊天不会自动重写。视频“聊当前句”和重新生成复盘会读取最新保存设置。</p>
      <details className="sh-prompt-usage" open><summary>哪一步会用到哪些提示词</summary><table><thead><tr><th>触发步骤</th><th>按顺序组合</th></tr></thead><tbody>
        <tr><td>AI 对话 · 开始</td><td>通用 → 所选场景 → 五项陪练选择 → 主题／材料（如有）</td></tr>
        <tr><td>视频 · 开启聊天</td><td>陪练角色 → 视频通用 → 入口模式 → 开场引导 → 资料说明 → 句子定位规则 → 编号全文／当前段</td></tr>
        <tr><td>视频 · 切句／聊当前句</td><td>当前句号 → 接续原聊天 → 接话引导；沿用开场全文和原入口模式</td></tr>
        <tr><td>书籍精读 · 开启语音陪读</td><td>语音陪读会话要求 → 程序补充的当前位置和附近书文；中途点击句子或再次开麦只补位置更新</td></tr>
        <tr><td>重点卡片 · 开始</td><td>AI 对话整套 → 卡片角色 → 时间主题 → 提示 → 练法 → 收尾 → 资料说明 → 所选卡片</td></tr>
        <tr><td>结束／重新生成复盘</td><td>总体 → 纠错范围 → 收藏句分析 → 能力评估 → 结果格式 → 收藏与实际记录 → 请求标记</td></tr>
        <tr><td>卡片复盘的附加部分</td><td>卡片更新格式 → 更新范围 → 表现判定 → 引用依据 → 选中卡片与编号对话</td></tr>
        <tr><td>复习 · 辅助选卡</td><td>在下方“复习选卡”单独设置：选卡要求 → 程序输出契约 → 候选与相关记录。DeepSeek 或独立 ChatGPT 只准备后续卡片；本地方式不发送。</td></tr>
      </tbody></table><p>视频开场一次发送编号全文，切句时在同一聊天补一句进度提示，语音不退出重开。暂停语音和播放原声不发送消息；继续语音时检查最终位置，未换句不重发。整篇陪练仍沿用全文。视频导入、听写匹配、录音评测和本地查词不使用 ChatGPT 提示词。</p></details>
      <div className="sh-prompt-levels" role="group" aria-label="提示词设置级别">{([['basic', '基础'], ['practice', '进阶'], ['video', '视频陪练'], ['book', '书籍精读'], ['cards', '重点卡片'], ['advanced', '高级'], ['flow', '完整流程']] as const).map(([key, label]) => <button type="button" key={key} aria-pressed={level === key} onClick={() => setLevel(key)}>{label}</button>)}</div>
      {level === 'basic' && <div className="sh-prompt-level"><p>基础：AI 对话和重点卡片开场使用的通用要求。视频陪练使用“视频陪练”中的独立通用要求。</p>
        <PromptEditor id="base-prompt" label="通用提示词" value={preferences.basePrompt} defaultValue={defaultBasePrompt} disabled={disabled} base onChange={basePrompt => onChange({ basePrompt })} onReset={() => onChange({ basePrompt: defaultBasePrompt })}/>
      </div>}
      {level === 'video' && <div className="sh-prompt-level"><TemplateGroup id="video" title="视频陪练提示词" description="开启聊天使用角色、通用要求、入口模式、开场和编号全文；切句只发送当前句号、接续与接话引导。接续模板中的 {{sentence}} 会替换为当前句号。" entries={videoEntries} preferences={preferences} onChange={onChange} disabled={disabled}/></div>}
      {level === 'book' && <div className="sh-prompt-level"><p>书籍精读：开启语音陪读时发送一次，要求 AI 在同一次语音对话中用英语讨论不断切换的书文位置。修改会在下一次开启语音陪读时生效；点击句子同步语境、手动开关麦克风和字幕不修改这里的设置。</p><TemplateGroup id="book" title="书籍精读提示词" description="语音陪读会话默认使用英语交流；点击句子或再次开麦时，程序会补充当前位置、精读单元和附近原文。" entries={bookEntries} preferences={preferences} onChange={onChange} disabled={disabled}/></div>}
      {level === 'cards' && <div className="sh-prompt-level"><TemplateGroup id="cards" title="重点卡片提示词" description="在 AI 对话模板之后追加，卡片要求优先。时间与主题支持 {{minutes}} 和 {{theme}}，发送时替换为本次选择；真实练习追加实际选中的卡片及生活联系。" entries={cardEntries} preferences={preferences} onChange={onChange} disabled={disabled}/><TemplateGroup id="card-review" title="卡片复盘提示词" description="只有结束或重新生成包含重点卡片的复盘时才追加；与普通复盘要求共同使用，结果格式在高级页只读展示。" entries={cardReviewEntries} preferences={preferences} onChange={onChange} disabled={disabled}/></div>}
      {level === 'flow' && <PromptFlowPreview preferences={preferences}/>}
      {level === 'practice' && <div className="sh-prompt-level"><p>进阶：按练习内容调整场景，以及“希望 AI 怎样陪练”的各个选项。</p>
      <TemplateGroup id="scene" title="场景提示词" description="编辑两个快捷场景，以及粘贴主题或材料时的引导要求。这里修改提示词，不会切换首页当前选择。" entries={sceneEntries} preferences={preferences} onChange={onChange} disabled={disabled}/>
      <TemplateGroup id="coaching" title="希望 AI 怎样陪练" description="分别编辑五个维度中每个选项的具体要求。首页的选择决定练习时使用哪一项。" entries={coachingEntries} preferences={preferences} onChange={onChange} disabled={disabled}/>
      </div>}
      {level === 'advanced' && <div className="sh-prompt-level"><p>高级：调整结束后的复盘要求，或检查实际使用的完整练习提示词。</p>
      <TemplateGroup id="review" title="复盘提示词" description="编辑复盘重点、纠错范围、句子分析和能力评估要求。新复盘和重新生成复盘使用最新保存的设置，结果格式由软件自动补充。" entries={reviewEntries} preferences={preferences} onChange={onChange} disabled={disabled}/>
      <PromptContracts/>
      <div className="sh-prompt-actions"><button type="button" className="sh-link" aria-expanded={preview} aria-controls="prompt-preview" onClick={() => setPreview(value => !value)}>{preview ? '收起完整预览' : '预览完整提示词'}</button></div>
      {preview && <div id="prompt-preview" className="sh-prompt-preview">
        <label className="sh-prompt-selector">预览练习场景<select value={previewActivity} onChange={event => setPreviewActivity(event.target.value as PracticePreferences['activity'])}>{Object.entries(scenes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <p>陪练选项：{coachingSummary(preferences.coaching)}。预览切换不会改变首页选择。</p>
        {missingMaterial ? <p>先在练习页填写主题或材料，即可预览这一模式的完整提示词。</p> : <textarea aria-label="完整提示词预览" className="sh-prompt-editor" readOnly value={buildCoachingPrompt({ ...preferences, activity: previewActivity })} spellCheck={false}/>}</div>}
      </div>}
    </div>}
  </section>
}
