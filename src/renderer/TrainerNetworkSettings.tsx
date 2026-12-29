import { useEffect, useState } from 'react'
import type { TrainerApi } from '../shared/trainer'
import { defaultTrainerNetworkSettings, trainerNetworkSettingsSchema, type TrainerNetworkSettings } from '../shared/trainer-task'

export function TrainerNetworkSettings({ api, busy, onSettings, visible }: { api: TrainerApi; busy: boolean; onSettings: (settings: TrainerNetworkSettings) => void; visible: boolean }) {
  const [settings, setSettings] = useState({ ...defaultTrainerNetworkSettings }), [ready, setReady] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false)
  useEffect(() => {
    let active = true
    void api.networkSettings().then(value => { if (active) { setSettings(value); onSettings(value) } }).catch(() => { if (active) setError('网络设置暂时无法读取，可重新保存设置。') }).finally(() => { if (active) setReady(true) })
    return () => { active = false }
  }, [api])
  const change = (patch: Partial<TrainerNetworkSettings>) => { setSettings(s => ({ ...s, ...patch })); setSaved(false); setError('') }
  return <details className="vt-panel vt-network" hidden={!visible}><summary>网络设置</summary>
    <form onSubmit={e => { e.preventDefault(); void (async () => {
      setSaving(true); setError(''); setSaved(false)
      try {
        const parsed = trainerNetworkSettingsSchema.safeParse(settings)
        if (!parsed.success) throw new Error(parsed.error.issues[0].message)
        const value = await api.saveNetworkSettings(parsed.data); setSettings(value); onSettings(value); setSaved(true)
      } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setSaving(false) }
    })() }}>
      <fieldset disabled={!ready || busy || saving}>
        <label>下载网络<select aria-label="下载网络" value={settings.mode} onChange={e => change({ mode: e.target.value as TrainerNetworkSettings['mode'] })}>
          <option value="auto">自动跟随系统（推荐）</option><option value="system">使用系统路由（直连 / TUN）</option><option value="proxy">指定代理</option>
        </select></label>
        <small>{settings.mode === 'auto' ? '按网页、字幕与音频的实际地址应用系统代理 / PAC 规则。' : settings.mode === 'system' ? '关闭应用层代理，由系统网络和 TUN 路由决定出口。' : '所有外部视频请求使用指定代理；连接失败不会擅自改为直连。'}</small>
        {settings.mode === 'proxy' && <label>代理地址<input aria-label="代理地址" type="text" autoComplete="off" spellCheck={false} value={settings.proxyUrl} onChange={e => change({ proxyUrl: e.target.value })} placeholder="http://127.0.0.1:7897 或 socks5://127.0.0.1:1080" maxLength={2000}/><small>支持 HTTP、HTTPS、SOCKS4/5；包括账号密码的配置仅在本机加密保存。</small></label>}
        <label className="vt-check"><input type="checkbox" checked={settings.showProgress} onChange={e => change({ showProgress: e.target.checked })}/>显示下载与处理进度</label>
        <button className="sh-secondary" type="submit">{saving ? '正在保存…' : '保存网络与进度设置'}</button>
      </fieldset>
    </form>
    {saved && <p role="status">设置已保存，将用于下一次任务。</p>}{error && <p className="sh-error" role="alert">{error}</p>}
  </details>
}
