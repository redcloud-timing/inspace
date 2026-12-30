import { useEffect, useRef, useState } from 'react'
import type { TransferCounts, TransferPreview } from '../shared/learning-transfer'
import type { PracticePreferences } from '../shared/practice-options'
import { userFacingError } from '../shared/user-facing-error'

const describe = (counts: TransferCounts) => `${counts.conversations} 段对话 · ${counts.cards} 张卡片 · ${counts.events} 条卡片历史 · ${counts.materials} 份训练材料 · ${counts.attempts} 次训练结果`
export function LearningTransfer({ disabled, prepare, onBusy, onImported }: {
  disabled: boolean; prepare: () => Promise<void>; onBusy: (busy: boolean) => void;
  onImported: (directory: string, preferences?: PracticePreferences) => void
}) {
  const [busy, setBusy] = useState(false), [preview, setPreview] = useState<TransferPreview>(), [usePreferences, setUsePreferences] = useState(true)
  const [message, setMessage] = useState(''), [error, setError] = useState(''), [warnings, setWarnings] = useState<string[]>([])
  const pending = useRef<string | undefined>(undefined), working = useRef(false)
  useEffect(() => () => { if (pending.current) void window.speaksub.transfer.cancel(pending.current).catch(() => undefined) }, [])
  const run = async (action: () => Promise<void>) => {
    if (working.current) return
    working.current = true; setBusy(true); onBusy(true); setError(''); setMessage(''); setWarnings([])
    try { await prepare(); await action() } catch (e) { setError(userFacingError(e, '迁移未完成，请检查文件格式、磁盘空间和文件夹权限。')) }
    finally { working.current = false; setBusy(false); onBusy(false) }
  }
  return <section className="sh-settings-panel sh-transfer"><h2>把学习带走</h2>
    <p>将对话、卡片及成长记录、复习进度、训练材料与原声音频保存为一个迁移包。</p>
    <div className="sh-inline"><button className="sh-secondary" disabled={disabled || busy} onClick={() => void run(async () => {
      const result = await window.speaksub.transfer.export()
      if (result) { setMessage(`迁移包已保存：${result.path}`); setWarnings(result.warnings) }
    })}>导出学习迁移包</button><button className="sh-secondary" disabled={disabled || busy} onClick={() => void run(async () => {
      const result = await window.speaksub.transfer.preview()
      if (result) { pending.current = result.token; setPreview(result); setUsePreferences(true) }
    })}>选择迁移包</button></div>
    <p className="sh-muted">ZIP 内含可直接阅读的 Markdown 和通用 JSON。文件未加密，请妥善保管。不包含登录状态、Cookie、密钥或模型缓存。</p>
    <p className="sh-muted">书籍正文、阅读进度和朗读缓存不随迁移包导出。收藏卡片包含原句。“学习方法”的自添文章、置顶与心得保存在本机独立方法库，暂不包含在此迁移包中。</p>
    <p className="sh-muted">卡片复习问题和新的学习足迹会随包保留；选卡方式、自定义选卡要求及 DeepSeek 密钥保存在本机设置，不随包迁移。</p>
    {busy && <p role="status">正在处理，请稍候…</p>}
    {preview && <div className="sh-transfer-preview"><h3>导入前确认</h3><p>{preview.fileName} · {new Date(preview.createdAt).toLocaleString('zh-CN')}</p><p>{describe(preview.counts)}</p>
      <p>本次新增：{describe(preview.added)}</p><p>跳过 {preview.duplicates} 条完全相同的记录 · 原声音频 {(preview.mediaBytes / 1024 / 1024).toFixed(1)} MB</p>
      <p>导入完成后，会切换到新建的合并档案目录。当前目录完整保留，可通过“选择记录文件夹”切回。</p>
      <label className="sh-transfer-choice"><input type="checkbox" checked={usePreferences} disabled={busy} onChange={e => setUsePreferences(e.target.checked)}/>同时恢复个人话题、练习时长和陪练提示词设置</label>
      {preview.warnings.length > 0 && <ul>{preview.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>}
      {preview.conflicts.length > 0 && <div role="alert"><p>有 {preview.conflicts.length} 条记录使用相同 ID，但内容不同。为保留双方历史，本次导入已阻止。可以先选择一个空的记录文件夹，再导入这个包。</p><details><summary>查看冲突记录</summary><ul>{preview.conflicts.slice(0, 50).map((value, i) => <li key={i}>{value}</li>)}</ul></details></div>}
      <div className="sh-inline"><button className="sh-primary" disabled={disabled || busy || preview.conflicts.length > 0} onClick={() => void run(async () => {
        const result = await window.speaksub.transfer.import(preview.token, usePreferences)
        pending.current = undefined; setPreview(undefined); onImported(result.directory, result.preferences)
        setMessage(`已导入并切换到：${result.directory}。原档案保留在：${result.previousDirectory}`)
      })}>确认导入</button><button className="sh-secondary" disabled={busy} onClick={() => void run(async () => { await window.speaksub.transfer.cancel(preview.token); pending.current = undefined; setPreview(undefined) })}>取消</button></div>
    </div>}
    {message && <p role="status" className="sh-path">{message}</p>}{warnings.length > 0 && <ul>{warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>}
    {error && <p className="sh-error" role="alert">{error}</p>}
  </section>
}
