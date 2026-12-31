import { z } from 'zod'

export const trainerNetworkSettingsSchema = z.object({
  mode: z.enum(['auto', 'system', 'proxy']).default('auto'),
  proxyUrl: z.string().trim().max(2000).default(''),
  showProgress: z.boolean().default(true)
}).superRefine((v, ctx) => {
  if (!v.proxyUrl && v.mode !== 'proxy') return
  try {
    const url = new URL(v.proxyUrl)
    if (!['http:', 'https:', 'socks5:', 'socks5h:', 'socks4:', 'socks4a:'].includes(url.protocol) || !url.hostname || url.search || url.hash || (url.pathname && url.pathname !== '/')) throw new Error()
    if (utf8Length(decodeURIComponent(url.username)) > 255 || utf8Length(decodeURIComponent(url.password)) > 255) throw new Error()
  } catch { ctx.addIssue({ code: 'custom', message: '请填写有效的 HTTP、HTTPS 或 SOCKS 代理地址，例如 http://127.0.0.1:7897。' }) }
})
const utf8Length = (value: string) => new TextEncoder().encode(value).length
export type TrainerNetworkSettings = z.infer<typeof trainerNetworkSettingsSchema>
export const defaultTrainerNetworkSettings: TrainerNetworkSettings = { mode: 'auto', proxyUrl: '', showProgress: true }
export const trainerTaskStages = {
  starting: '正在准备训练服务', resolving: '正在解析视频与网络路线', downloading: '正在下载原声',
  converting: '正在截取或转换音频', separating: '正在分离人声', models: '正在准备本地语音模型',
  aligning: '正在识别、对齐并分段', saving: '正在保存练习材料', completed: '处理完成', cancelled: '处理已取消', failed: '处理未完成'
} as const
const metric = z.number().finite().nonnegative()
export const trainerTaskProgressSchema = z.object({
  taskId: z.string().uuid(), sequence: metric.int(), phase: metric.int(), stage: z.enum(Object.keys(trainerTaskStages) as [keyof typeof trainerTaskStages, ...(keyof typeof trainerTaskStages)[]]),
  detail: z.enum(['range', 'full', 'retry-full', 'recognition', 'alignment']).optional(),
  percent: metric.max(100).optional(), downloadedBytes: metric.optional(), totalBytes: metric.optional(), totalBytesEstimated: z.boolean().optional(),
  speedBytesPerSecond: metric.optional(), etaSeconds: metric.optional(), processedSeconds: metric.optional(), totalSeconds: metric.optional(),
  completedWindows: metric.int().optional(), totalWindows: metric.int().optional(), elapsedSeconds: metric.optional(),
  networkRoute: z.enum(['direct', 'proxy']).optional()
})
export type TrainerTaskProgress = z.infer<typeof trainerTaskProgressSchema>
