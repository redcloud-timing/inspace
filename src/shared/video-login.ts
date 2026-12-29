export type VideoLoginSite = 'youtube' | 'bilibili'
export interface VideoLoginState { site: VideoLoginSite; label: string; saved: boolean; active: boolean }
export const videoSiteLabels = { youtube: 'YouTube', bilibili: '哔哩哔哩' } as const
export function videoLoginSite(value: string): VideoLoginSite | undefined {
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
    const host = url.hostname.toLowerCase()
    if (host === 'youtu.be' || host === 'www.youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) return 'youtube'
    if (host === 'b23.tv' || host === 'bilibili.com' || host.endsWith('.bilibili.com')) return 'bilibili'
  } catch { /* Unsupported links retain the existing file-import path. */ }
}

/** One stable identity for watch, share, Shorts, live replay and embed links. */
export function youtubeVideoId(value: string): string | undefined {
  if (videoLoginSite(value) !== 'youtube') return
  const url = new URL(value)
  const id = ['youtu.be', 'www.youtu.be'].includes(url.hostname) ? url.pathname.split('/')[1]
    : url.pathname === '/watch' ? url.searchParams.get('v')
    : /^\/(?:shorts|live|embed|v)\/([^/]+)/.exec(url.pathname)?.[1]
  return id && /^[\w-]{11}$/.test(id) ? id : undefined
}

export function videoLinkInput(value: string) {
  const trimmed = value.trim()
  return /^(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\//i.test(trimmed) ? 'https://' + trimmed : trimmed
}

export function videoAddress(value: string) {
  const address = videoLinkInput(value)
  let url: URL
  try { url = new URL(address) } catch { throw new Error('请粘贴完整的视频链接。') }
  if (!/^https?:\/\//i.test(address) || url.username || url.password || address.length > 4000)
    throw new Error('请使用不含账号密码的 HTTP 或 HTTPS 视频链接。')
  if (videoLoginSite(address) !== 'youtube') return address
  const id = youtubeVideoId(address)
  if (!id) throw new Error('请粘贴单个 YouTube 视频的链接，频道或播放列表无法直接导入。')
  return 'https://www.youtube.com/watch?v=' + id
}

export function linkedTime(value: string): number {
  try {
    const url = new URL(value.includes('://') ? value : 'https://' + value)
    if (!youtubeVideoId(url.href)) return 0
    const time = url.searchParams.get('t') || url.searchParams.get('start') || url.hash.replace(/^#t=/, '')
    const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(time)
    if (!match) return 0
    const n = Number(match[1] || 0)*3600 + Number(match[2] || 0)*60 + Number(match[3] || 0)
    return Number.isSafeInteger(n) ? n : 0
  } catch { return 0 }
}
