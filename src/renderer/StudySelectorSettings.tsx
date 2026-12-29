import { useEffect, useRef, useState } from 'react'
import { defaultSelectionPrompt, selectionOutputContract, type SelectorSettingsView, type SelectorStats } from '../shared/study-selector'
import { userFacingError } from '../shared/user-facing-error'
import './study.css'

export function StudySelectorSettings({disabled}:{disabled:boolean}) {
  const [settings,setSettings]=useState<SelectorSettingsView>();const [key,setKey]=useState('');const [clearKey,setClearKey]=useState(false)
  const [error,setError]=useState('');const [notice,setNotice]=useState('');const [busy,setBusy]=useState(false);const [preview,setPreview]=useState('');const working=useRef(false)
  const [stats,setStats]=useState<SelectorStats[]>([])
  useEffect(()=>{let active=true;if(window.speaksub.study?.stats)void window.speaksub.study.stats().then(value=>{if(active)setStats(value)}).catch(()=>undefined);return()=>{active=false}},[])
  useEffect(()=>{let active=true;if(window.speaksub.study)void window.speaksub.study.settings().then(value=>{if(active)setSettings(value)}).catch(reason=>{if(active)setError(userFacingError(reason))});return()=>{active=false}},[])
  const save=async(showPreview=false)=>{
    if(!settings||working.current)return;working.current=true;setBusy(true);setError('');setNotice('')
    try{const {hasKey:_hasKey,...value}=settings;const saved=await window.speaksub.study.saveSettings({...value,...(key.trim()?{apiKey:key}:{}),clearKey});setSettings(saved);setKey('');setClearKey(false);setNotice('选卡设置已保存，下次进入复习时生效。');if(showPreview)setPreview(await window.speaksub.study.preview())}
    catch(reason){setError(userFacingError(reason))}finally{working.current=false;setBusy(false)}
  }
  return <section className="sh-settings-panel study-settings"><h2>复习选卡</h2><p>选卡可以用本地程序、DeepSeek 接口或独立的 ChatGPT 网页。围绕卡片深入聊天始终使用 ChatGPT。</p>
    {error&&<p className="sh-error" role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {!settings?<p>请重新打开程序以加载选卡设置。</p>:<form onSubmit={event=>{event.preventDefault();void save()}}><fieldset disabled={disabled||busy}>
      <label>选卡方式<select aria-label="选卡方式" value={settings.provider} onChange={event=>{setSettings({...settings,provider:event.target.value as SelectorSettingsView['provider']});setPreview('')}}><option value="local">本地程序 · 立即开始</option><option value="deepseek">DeepSeek · 辅助选卡</option><option value="chatgpt">ChatGPT · 辅助选卡</option></select></label>
      <p className="study-soft">首张由本地立即安排，AI 在后台准备后续内容；尚未准备好时继续使用本地安排。眼前的卡片不会突然改变。启用 AI 后，仅向所选服务发送最多 20 张候选卡及相关学习记录、主动填写的生活联系。选择本地程序时不发送选卡请求。</p>
      {settings.provider==='deepseek'&&<><label>DeepSeek 模型<input required maxLength={100} value={settings.model} onChange={event=>setSettings({...settings,model:event.target.value})}/></label><label>DeepSeek API 密钥<input type="password" autoComplete="off" maxLength={500} value={key} onChange={event=>setKey(event.target.value)} placeholder={settings.hasKey?'已有加密保存的密钥；留空保留':'填写后在本机加密保存'}/></label><label className="study-check"><input type="checkbox" checked={clearKey} onChange={event=>setClearKey(event.target.checked)}/>移除已保存的 DeepSeek 密钥</label><p className="study-soft">固定连接 DeepSeek 官方接口。密钥不进入提示词、学习档案或迁移包。</p></>}
      {settings.provider==='chatgpt'&&<p className="study-soft">沿用已连接账号的登录状态，在独立页面进行选卡，不切换学习聊天。不需要另填 OpenAI API 密钥。</p>}
      <details><summary>选卡提示词与完整预览</summary><label>选卡要求<textarea aria-label="选卡要求" maxLength={8000} value={settings.prompt} onChange={event=>{setSettings({...settings,prompt:event.target.value});setPreview('')}}/></label><div className="study-main-actions"><button type="button" className="sh-secondary" onClick={()=>{setSettings({...settings,prompt:defaultSelectionPrompt});setPreview('')}}>恢复默认选卡要求</button><button type="button" className="sh-secondary" onClick={()=>void save(true)}>保存并预览完整选卡提示词</button></div><p className="study-soft">下面的输出契约由程序维护；两种 AI 使用同一套要求和校验。预览用当前资料演示下一张的准备请求，不会发送；实际内容随本次已练卡片和反馈变化。ChatGPT 预览中的请求标记为示例。</p><textarea aria-label="选卡输出契约" readOnly value={selectionOutputContract}/>{preview&&<label>完整选卡提示词预览<textarea aria-label="完整选卡提示词预览" readOnly value={preview}/></label>}</details>
      <button className="sh-primary">{busy?'正在保存…':'保存选卡设置'}</button>
    </fieldset></form>}
    {!!stats.some(item=>item.offers)&&<details className="study-statistics"><summary>复习记录</summary><div><table><thead><tr><th>选卡方式</th><th>记住</th><th>本地接续</th></tr></thead><tbody>{stats.map(item=><tr key={item.provider}><td>{{local:'本地',deepseek:'DeepSeek',chatgpt:'ChatGPT'}[item.provider]}</td><td>{item.remembered}</td><td>{item.fallbacks}</td></tr>)}</tbody></table></div></details>}

  </section>
}
