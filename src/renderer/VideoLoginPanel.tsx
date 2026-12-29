import { useEffect, useRef, useState } from 'react'
import type { TrainerApi } from '../shared/trainer'
import { videoLoginSite, videoSiteLabels, type VideoLoginState } from '../shared/video-login'
import { userFacingError } from '../shared/user-facing-error'

export function VideoLoginPanel({ api, url, disabled, retry, onImported, onBusy }: {
  api: TrainerApi; url: string; disabled: boolean; retry: boolean
  onImported: () => void; onBusy: (busy: boolean) => void
}) {
  const site = videoLoginSite(url)
  const [state, setState] = useState<VideoLoginState>(), [working, setWorking] = useState(false), [error, setError] = useState('')
  const generation = useRef(0), mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; generation.current++; void api.cancelVideoLogin?.().catch(() => undefined) }
  }, [api])
  useEffect(() => {
    generation.current++; setWorking(false); setState(undefined); setError('')
    const token = generation.current
    let current = true
    void api.cancelVideoLogin?.().then(() => site ? api.videoLoginState?.(url) : undefined).then(value => { if (current && token === generation.current) setState(value) }).catch(e => { if (current && token === generation.current) setError(userFacingError(e)) })
    return () => { current = false }
    // Site changes cancel the old site's login; editing a video on the same site does not.
  }, [site, api])
  useEffect(() => { onBusy(working || Boolean(state?.active)); return () => onBusy(false) }, [working, state?.active, onBusy])
  useEffect(() => {
    if (!state?.active || working) return
    const token = generation.current
    const timer = setInterval(async () => {
      try {
        const latest = await api.videoLoginState(url)
        if (mounted.current && token === generation.current && !latest?.active) {
          setState(latest); setError('登录已结束，请重新打开登录窗口。')
        }
      } catch { /* The next explicit action reports storage errors. */ }
    }, 5000)
    return () => clearInterval(timer)
  }, [api, url, state?.active, working])
  const action = async (operation: () => Promise<VideoLoginState | undefined>, imported = false) => {
    const token = ++generation.current; setWorking(true); setError('')
    try {
      const next = await operation()
      if (mounted.current && token === generation.current) { setState(next); if (imported) onImported() }
    } catch (e) {
      const latest = await api.videoLoginState(url).catch(() => undefined)
      if (mounted.current && token === generation.current) { setState(latest); setError(userFacingError(e)) }
    }
    finally { if (mounted.current && token === generation.current) setWorking(false) }
  }
  if (!site) return null
  return <section className="vt-panel vt-video-login" aria-label="视频网站快捷登录">
    <strong>{videoSiteLabels[site]} 登录</strong>
    <p>{state?.active ? '在弹出的浏览器窗口登录，并确认视频可以播放，再回到这里完成导入。' : state?.saved ? '已保存本站登录信息，提取时自动使用。' : '仅在网站要求时登录，无需导出 Cookie。'}</p>
    <div className="vt-row">
      {state?.active ? <>
        <button className="sh-primary" disabled={disabled || working} onClick={() => void action(() => api.completeVideoLogin(url), true)}>{retry ? '完成登录并重试' : '完成并导入登录'}</button>
        <button className="sh-secondary" onClick={() => void action(async () => { await api.cancelVideoLogin(); return api.videoLoginState(url) })}>取消登录</button>
      </> : <>
        <button className="sh-secondary" disabled={disabled || working} onClick={() => void action(() => api.beginVideoLogin(url))}>{working ? '正在打开登录窗口…' : state?.saved ? '重新登录' : '登录视频网站'}</button>
        {(state?.saved || error.includes("无法读取")) && <button className="sh-link" disabled={disabled || working} onClick={() => void action(() => api.clearVideoLogin(url))}>清除快捷登录</button>}
      </>}
    </div>
    {error && <p className="sh-error" role="alert">{error}</p>}
  </section>
}
