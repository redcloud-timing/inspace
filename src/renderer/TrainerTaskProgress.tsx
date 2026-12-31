import { trainerTaskStages, type TrainerNetworkSettings, type TrainerTaskProgress } from '../shared/trainer-task'

const size = (bytes: number) => bytes >= 1048576 ? `${(bytes/1048576).toFixed(1)} MB` : `${(bytes/1024).toFixed(1)} KB`
const duration = (seconds: number) => seconds < 60 ? `${Math.floor(seconds)} 秒` : `${Math.floor(seconds/60)} 分 ${Math.floor(seconds%60)} 秒`
export function TrainerTaskProgress({ progress, settings, fallback }: { progress?: TrainerTaskProgress; settings: TrainerNetworkSettings; fallback: string }) {
  const p = progress
  const ffmpeg = p?.stage === 'downloading' && p.processedSeconds !== undefined
  return <div className="vt-task-progress" role="status" aria-live="polite">
    <strong>{p ? trainerTaskStages[p.stage] : fallback}{p?.percent !== undefined ? ` · ${Math.floor(p.percent)}%` : ''}</strong>
    <progress aria-label="当前阶段进度" max={100} value={p?.percent}/>
    <div className="vt-task-metrics">
      {p?.detail === 'retry-full' && <span>分段连接未成功，正在改用完整下载后截取。</span>}
      {p?.downloadedBytes !== undefined && <span>{ffmpeg ? '已写入音频' : '已下载'} {size(p.downloadedBytes)}{p.totalBytes ? ` / ${size(p.totalBytes)}${p.totalBytesEstimated ? '（估算）' : ''}` : ' · 总大小未知'}</span>}
      {p?.speedBytesPerSecond !== undefined && <span>{ffmpeg && '网络接收 '}{size(p.speedBytesPerSecond)}/秒</span>}
      {p?.etaSeconds !== undefined && <span>预计还需 {duration(p.etaSeconds)}</span>}
      {p?.processedSeconds !== undefined && <span>已处理 {duration(p.processedSeconds)}{p.totalSeconds ? ` / ${duration(p.totalSeconds)}` : ''}</span>}
      {p?.totalWindows !== undefined && <span>已处理 {p.completedWindows ?? 0} / {p.totalWindows} 个音频窗口</span>}
      {p?.elapsedSeconds !== undefined && <span>已用 {duration(p.elapsedSeconds)}</span>}
      {p?.networkRoute && <span>网络：{settings.mode === 'auto' ? '系统规则' : settings.mode === 'system' ? '系统路由' : '指定代理'} → {p.networkRoute === 'proxy' ? '代理' : '系统网络'}</span>}
    </div>
    {p?.stage === 'models' && <small>首次使用可能需要下载模型；已准备的模型会从本地加载。</small>}
  </div>
}
