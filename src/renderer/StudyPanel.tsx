import { useEffect, useRef, useState } from 'react'
import type { CardPracticeRequest } from '../shared/learning-notebook'
import type { StudyOffer } from '../shared/study-selector'
import { userFacingError } from '../shared/user-facing-error'
import { ReviewCard } from './ReviewCard'
import './study.css'

export function StudyPanel({onPractice,onChanged}:{onPractice:(request:CardPracticeRequest)=>void|Promise<void>;onChanged:()=>void|Promise<void>;onSettings?:()=>void}) {
  const [offer,setOffer]=useState<StudyOffer>(),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const current=useRef<StudyOffer|undefined>(undefined),alive=useRef(true),working=useRef(false),sequence=useRef(0),recorded=useRef(new Set<string>())
  const accept=(value:StudyOffer)=>{
    current.current=value;setOffer(value)
    if(value.pendingAI)void window.speaksub.study.refine(value.offerId).catch(()=>undefined)
  }
  const begin=async()=>{
    const token=++sequence.current
    if(!window.speaksub.study)throw new Error('请重新打开 SpeakHub。')
    if(current.current)await window.speaksub.study.end(current.current.runId)
    const value=await window.speaksub.study.start()
    if(!alive.current||token!==sequence.current){void window.speaksub.study.end(value.runId);return}
    accept(value)
  }
  useEffect(()=>{alive.current=true;void begin().catch(reason=>{if(alive.current)setError(userFacingError(reason))});return()=>{alive.current=false;sequence.current++;if(current.current)void window.speaksub.study?.end(current.current.runId).catch(()=>undefined)}},[])
  const run=async(work:()=>Promise<void>)=>{
    if(working.current)return;working.current=true;setBusy(true);setError('')
    try{await work()}catch(reason){if(alive.current)setError(userFacingError(reason))}finally{working.current=false;if(alive.current)setBusy(false)}
  }
  const next=async()=>{
    const value=current.current;if(!value?.card)return
    if(!recorded.current.has(value.offerId)){await window.speaksub.study.act(value.offerId,'remembered');recorded.current.add(value.offerId)}
    const following=await window.speaksub.study.next(value.runId)
    if(!alive.current)return
    accept(following);await onChanged()
  }
  return <aside className="study-panel" aria-label="复习">
    {error&&<div className="lc-error" role="alert">{error}<button disabled={busy} onClick={()=>void run(begin)}>重新加载</button></div>}
    {!offer&&!error?<p className="study-empty">加载中…</p>:offer?.card?<ReviewCard card={offer.card} disabled={busy} onNext={()=>void run(next)} onAI={()=>void run(async()=>{
      const value=current.current!;await window.speaksub.study.end(value.runId);await onPractice({cardIds:[value.card!.id],minutes:8,theme:''})
    })}/>:offer?<div className="study-empty">暂无待复习卡片。<button type="button" disabled={busy} onClick={()=>void run(begin)}>刷新</button></div>:null}
  </aside>
}
