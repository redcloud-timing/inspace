import { useCallback, useEffect, useState } from 'react'
import type { DictionaryAssetKind, DictionaryAssetStatus, DictionaryStatus } from '../shared/dictionary'
import { userFacingError } from '../shared/user-facing-error'

const KIND_INFO: Record<DictionaryAssetKind, { title: string; description: string; importLabel: string; hint: string }> = {
  text: {
    title: '文字词库',
    description: 'SQLite 词典（含英英/双语释义、音标、例句、搭配与词形索引）',
    importLabel: '导入文字词库…',
    hint: '请先从 Open Learner Dict 发布页下载 SQLite 词库（ZIP），再点击「导入文字词库…」选择该 ZIP 或解压出的 .sqlite 文件。'
  },
  audio: {
    title: '单词发音（英音 / 美音）',
    description: '离线 MDD 音频资源（英式 / 美式单词发音），可选安装',
    importLabel: '导入发音资源…',
    hint: '支持发布包中的 open-learner-dict.mdd，或包含它的 ZIP。未安装时文字查词不受影响。'
  },
  examples: {
    title: '例句发音',
    description: '可选的例句与搭配发音资源',
    importLabel: '导入例句资源…',
    hint: '支持包含例句与搭配音频的 MDD 文件，或包含它的 ZIP。'
  }
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function AssetStatusText({ asset }: { asset: DictionaryAssetStatus }) {
  if (!asset.installed) return <span className="dict-asset-state">{asset.error ? '读取异常' : '未安装'}</span>
  return <span className="dict-asset-state installed">已安装</span>
}

export function DictionarySettings() {
  const [status, setStatus] = useState<DictionaryStatus>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<DictionaryAssetKind | 'refresh' | 'open' | 'download'>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async (showNotice = false) => {
    setError('')
    try {
      const next = await window.speaksub.dictionary.status()
      setStatus(next)
      if (showNotice) setNotice('词库状态已刷新。')
    } catch (err) {
      setError(userFacingError(err, '读取词库状态失败。'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const importAsset = async (kind: DictionaryAssetKind) => {
    setBusy(kind)
    setNotice('')
    setError('')
    try {
      const result = await window.speaksub.dictionary.importAsset(kind)
      if (!result) { setNotice('已取消导入。'); return }
      setStatus(result.status)
      setNotice(result.message)
    } catch (err) {
      setError(userFacingError(err, '导入词库失败，请检查文件后重试。'))
    } finally {
      setBusy(undefined)
    }
  }

  const removeAsset = async (kind: DictionaryAssetKind) => {
    if (!window.confirm(`确定移除已安装的「${KIND_INFO[kind].title}」吗？\n\n这只删除本地词库文件，不会删除生词收藏、复习进度或对话记录。移除后可随时重新导入。`)) return
    setBusy(kind)
    setNotice('')
    setError('')
    try {
      const next = await window.speaksub.dictionary.removeAsset(kind)
      setStatus(next)
      setNotice(`已移除${KIND_INFO[kind].title}，学习记录不受影响。`)
    } catch (err) {
      setError(userFacingError(err, '移除词库失败。'))
    } finally {
      setBusy(undefined)
    }
  }

  const openDir = async () => {
    setBusy('open')
    setError('')
    try { await window.speaksub.dictionary.openDataDir() }
    catch (err) { setError(userFacingError(err, '打开词库目录失败。')) }
    finally { setBusy(undefined) }
  }

  const openDownloadPage = async () => {
    setBusy('download')
    setNotice('')
    setError('')
    try { await window.speaksub.dictionary.openDownloadPage() }
    catch (err) { setError(userFacingError(err, '打开下载页面失败，请稍后重试。')) }
    finally { setBusy(undefined) }
  }

  const kinds: DictionaryAssetKind[] = ['text', 'audio', 'examples']

  return <section className="sh-settings-panel dictionary-settings">
    <div className="sh-session-header">
      <div>
        <span className="sh-eyebrow">LOCAL DICTIONARY</span>
        <h2>本地词典</h2>
      </div>
      <button className="sh-secondary" disabled={busy !== undefined} onClick={() => { setBusy('refresh'); void load(true).finally(() => setBusy(undefined)) }}>{loading || busy === 'refresh' ? '读取中…' : '刷新状态'}</button>
    </div>
    <p>离线查词由 Open Learner Dict 提供。文字词库与音频资源分开管理，更新或移除词库不会改动你的收藏、复习进度和对话记录；查词不会请求在线翻译或大模型。</p>
    {status && !status.text.installed && !status.text.path && <div className="dict-download-guide" role="note">
      <div>
        <strong>首次使用：先下载文字词库</strong>
        <p>本应用不附带词库文件。请在 Open Learner Dict 发布页下载 SQLite 文字词库的 ZIP，然后点击下方「导入文字词库…」选择该 ZIP 或解压出的 .sqlite 文件。单词与例句音频是可选项，不影响查词。</p>
      </div>
      <button className="sh-secondary" disabled={busy !== undefined} onClick={() => void openDownloadPage()}>{busy === 'download' ? '正在打开…' : '打开下载页面'}</button>
    </div>}
    {notice && <p className="sh-muted" role="status">{notice}</p>}
    {error && <p className="sh-error" role="alert">{error}</p>}
    {loading && !status && <p className="sh-muted">正在读取安装状态…</p>}
    {status && <>
      <div className="dict-asset-grid">
        {kinds.map(kind => {
          const asset = status[kind]
          const info = KIND_INFO[kind]
          const removing = busy === kind
          return <div className="dict-asset" key={kind}>
            <div className="dict-asset-info">
              <strong>{info.title} <AssetStatusText asset={asset}/></strong>
              <p>{info.description}</p>
              {asset.installed && <p>
                {asset.version ? `版本 ${asset.version}` : '版本未标注'}
                {' · '}{formatBytes(asset.sizeBytes)}
                {asset.entryCount !== undefined ? ` · ${asset.entryCount.toLocaleString()} 个词条` : ''}
                {asset.audioCount !== undefined ? ` · ${asset.audioCount.toLocaleString()} 个音频` : ''}
                {asset.updatedAt ? ` · 更新于 ${new Date(asset.updatedAt).toLocaleString()}` : ''}
                {asset.path ? ` · ${asset.path}` : ''}
              </p>}
              {!asset.installed && <p className="dict-asset-meta">{info.hint}</p>}
              {asset.error && <p className="dict-asset-meta">{asset.error}</p>}
            </div>
            <div className="dict-asset-actions">
              {kind === 'text' && !asset.installed && <button className="sh-secondary" disabled={busy !== undefined} onClick={() => void openDownloadPage()}>{busy === 'download' ? '正在打开…' : '下载词库'}</button>}
              <button className="sh-secondary" disabled={busy !== undefined} onClick={() => void importAsset(kind)}>{busy === kind ? '处理中…' : asset.installed ? '更新 / 重新导入…' : info.importLabel}</button>
              {asset.installed && <button className="sh-secondary danger" disabled={busy !== undefined} onClick={() => void removeAsset(kind)}>{removing ? '移除中…' : '移除'}</button>}
            </div>
          </div>
        })}
      </div>
      <button className="sh-secondary" disabled={busy !== undefined} onClick={() => void openDir()}>打开词库数据目录</button>
      <p className="dict-asset-meta">数据目录：{status.dataDir}{status.bundled ? ' · 当前包含随应用附带的词库资源' : ''}</p>
      <p className="dict-attribution">
        词库来源：<a href={status.sourceUrl} target="_blank" rel="noreferrer">{status.sourceUrl}</a><br/>
        署名：{status.attribution} · 许可证：{status.license}（https://creativecommons.org/licenses/by-sa/4.0/）。词库数据与 SpeakHub 程序分开存放；更新或移除词库后即时生效，无需重启应用。
      </p>
    </>}
  </section>
}
