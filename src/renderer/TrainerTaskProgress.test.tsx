// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { defaultTrainerNetworkSettings, type TrainerTaskProgress as TrainerTaskProgressData } from '../shared/trainer-task'
import { TrainerTaskProgress } from './TrainerTaskProgress'

const base: TrainerTaskProgressData = {
  taskId: '00000000-0000-4000-8000-000000000000', sequence: 1, phase: 0, stage: 'downloading', detail: 'full'
}
const render = (progress: TrainerTaskProgressData) => renderToStaticMarkup(<TrainerTaskProgress progress={progress} settings={defaultTrainerNetworkSettings} fallback="正在处理"/>)

it('shows downloaded bytes against the estimated total together with download speed', () => {
  const html = render({ ...base, percent: 50, downloadedBytes: 5 * 1048576, totalBytes: 10 * 1048576,
    totalBytesEstimated: true, speedBytesPerSecond: 1.5 * 1048576, etaSeconds: 4 })
  expect(html).toContain('正在下载原声 · 50%')
  expect(html).toContain('已下载 5.0 MB / 10.0 MB（估算）')
  expect(html).toContain('1.5 MB/秒')
  expect(html).toContain('预计还需 4 秒')
})

it('does not invent a total size when the server has not reported one', () => {
  const html = render({ ...base, downloadedBytes: 512 * 1024, speedBytesPerSecond: 64 * 1024 })
  expect(html).toContain('已下载 512.0 KB · 总大小未知')
  expect(html).not.toContain('估算')
  expect(html).toContain('64.0 KB/秒')
})

it('distinguishes FFmpeg output size from inbound network speed', () => {
  const html = render({ ...base, detail: 'range', processedSeconds: 13, totalSeconds: 300,
    downloadedBytes: 128 * 1024, speedBytesPerSecond: 512 * 1024 })
  expect(html).toContain('已写入音频 128.0 KB')
  expect(html).toContain('网络接收 512.0 KB/秒')
  expect(html).not.toContain('已下载')
})
