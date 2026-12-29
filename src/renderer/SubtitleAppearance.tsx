import { useState } from 'react'
import type { SubtitlePreferences } from '../shared/types'
import { userFacingError } from '../shared/user-facing-error'
import './subtitle-appearance.css'

export function SubtitleAppearance({ settings }: { settings: SubtitlePreferences }) {
  const [error, setError] = useState(''), [choosing, setChoosing] = useState(false)
  const update = (patch: Partial<SubtitlePreferences>) => { setError(''); void window.speaksub.updateSubtitle(patch).catch(e => setError(userFacingError(e))) }
  const wallpaper = settings.wallpaper
  const changeWallpaper = (patch: Partial<NonNullable<SubtitlePreferences['wallpaper']>>) => { if (wallpaper) update({ wallpaper: { ...wallpaper, ...patch } }) }
  return <div className="subtitle-appearance-fields" aria-label="字幕外观设置">
    <label>字号 · {settings.fontSize}<input aria-label="外观字幕字号" type="range" min="12" max="64" value={settings.fontSize} onChange={e => update({ fontSize: Number(e.target.value) })}/></label>
    <label>每段字幕底色 · {Math.round((settings.lineOpacity ?? .72) * 100)}%<input aria-label="字幕底色透明度" type="range" min=".15" max="1" step=".05" value={settings.lineOpacity ?? .72} onChange={e => update({ lineOpacity: Number(e.target.value) })}/></label>
    <label>显示内容<select aria-label="外观显示内容" value={settings.mode} onChange={e => update({ mode: e.target.value as SubtitlePreferences['mode'] })}><option value="both">双方对话</option><option value="assistant">AI 回复</option><option value="user">我的表达</option></select></label>
    {settings.historyMode !== undefined && <label>历史内容<select aria-label="字幕历史内容" value={settings.historyMode} onChange={e => update({ historyMode: e.target.value as SubtitlePreferences['historyMode'] })}><option value="all">本次聊天 · 可滚动回看</option><option value="compact">紧凑字幕 · 只留最近几行</option></select></label>}
    {settings.historyMode === 'compact' ? <label>保留行数 · {settings.maxLines}<input aria-label="字幕保留行数" type="range" min="2" max="6" value={settings.maxLines} onChange={e => update({ maxLines: Number(e.target.value) })}/></label> : <small>保留本次聊天，窗口拉高可显示更多，向上滚动可回看。</small>}
    <div className="subtitle-wallpaper-actions"><button type="button" disabled={choosing} onClick={() => { setChoosing(true); setError(''); void window.speaksub.chooseSubtitleWallpaper().catch(e => setError(userFacingError(e))).finally(() => setChoosing(false)) }}>{choosing ? '正在导入…' : wallpaper ? '更换壁纸' : '选择本地壁纸'}</button>{wallpaper && <button type="button" onClick={() => update({ wallpaper: undefined })}>移除壁纸</button>}</div>
    {wallpaper ? <>
      <label>图片上下位置<input aria-label="壁纸位置" type="range" min="0" max="100" value={wallpaper.position} onChange={e => changeWallpaper({ position: Number(e.target.value) })}/></label>
      <label>暗色遮罩 · {Math.round(wallpaper.shade * 100)}%<input aria-label="壁纸暗色遮罩" type="range" min="0" max=".85" step=".05" value={wallpaper.shade} onChange={e => changeWallpaper({ shade: Number(e.target.value) })}/></label>
      <label>壁纸模糊 · {wallpaper.blur}px<input aria-label="壁纸模糊" type="range" min="0" max="24" value={wallpaper.blur} onChange={e => changeWallpaper({ blur: Number(e.target.value) })}/></label>
      <label>壁纸不透明度 · {Math.round(wallpaper.opacity * 100)}%<input aria-label="壁纸不透明度" type="range" min=".1" max="1" step=".05" value={wallpaper.opacity} onChange={e => changeWallpaper({ opacity: Number(e.target.value) })}/></label>
    </> : <>
      <label>背景样式<select aria-label="字幕背景样式" value={settings.background} onChange={e => update({ background: e.target.value as SubtitlePreferences['background'] })}><option value="glass">磨砂</option><option value="solid">纯色</option><option value="transparent">透明</option></select></label>
      <label>背景颜色<input aria-label="字幕背景颜色" type="color" value={settings.backgroundColor} onChange={e => update({ backgroundColor: e.target.value })}/></label>
      <label>背景不透明度<input aria-label="字幕背景不透明度" type="range" min=".1" max="1" step=".05" value={settings.backgroundOpacity} onChange={e => update({ backgroundOpacity: Number(e.target.value) })}/></label>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>
}
