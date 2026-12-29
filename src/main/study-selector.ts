import { randomUUID } from 'node:crypto'
import type { LearningNotebook } from './learning-notebook'
import type { StudySelectorSettings } from './study-selector-settings'
import { buildSelectionPrompt, candidatesForStudy, deepSeekSelectionBody, localStudyChoice, selectionRequestPrompt, validateStudyChoice, type StudyAction, type StudyChoice, type StudyContext, type StudyOffer, type StudyTrace, type SelectorSettingsView } from '../shared/study-selector'

type Offer = { view:StudyOffer; context:StudyContext; trace:Omit<StudyTrace,'action'>; state:'preview'|'started'|'revealed'|'done'; controller?:AbortController; hinted?:boolean }
type Run = { seen:Set<string>; easier:boolean; previousKind?:string; previousTitle?:string; current?:Offer; notebook:LearningNotebook; at:number; prepared?:{choice:StudyChoice;context:StudyContext;settings:SelectorSettingsView;latencyMs:number;at:number} }
export class StudySelector {
  private runs=new Map<string,Run>()
  constructor(private notebook:()=>LearningNotebook, private settings:StudySelectorSettings, private ai:{deepseek:(prompt:string,model:string,key:string,signal:AbortSignal)=>Promise<unknown>;chatgpt:(prompt:string,signal:AbortSignal)=>Promise<unknown>}) {}
  private getRun(id:string):Run { const run=this.runs.get(id);if(!run || run.notebook!==this.notebook() || Date.now()-run.at>4*3600000) throw new Error('这次复习已结束，请重新开始。');run.at=Date.now();return run }
  private getOffer(id:string):{run:Run;offer:Offer} { for(const [runId,entry] of this.runs){if(entry.current?.view.offerId===id){const run=this.getRun(runId);return {run,offer:run.current!}}}throw new Error('这张安排已更新，请重新开始。') }
  private context(run?:Run):StudyContext {
    const data=this.notebook().snapshot(),state={opening:!run?.seen.size,easier:run?.easier??false,excluded:[...(run?.seen??[])],previousKind:run?.previousKind,previousTitle:run?.previousTitle}
    return {...state,interests:data.interests,candidates:candidatesForStudy(data.cards,data.events,state,new Date())}
  }
  preview():string {
    const settings=this.settings.get();let context=this.context()
    const first=localStudyChoice(context),card=context.candidates.find(c=>c.card.id===first.cardId)?.card
    if(settings.provider!=='local'&&card)context=this.context({seen:new Set([card.id]),easier:false,previousKind:card.kind,previousTitle:card.title,notebook:this.notebook(),at:Date.now()})
    const prompt=buildSelectionPrompt(context,settings.prompt)
    return settings.provider==='deepseek'?JSON.stringify(deepSeekSelectionBody(prompt,settings.model),null,2):settings.provider==='chatgpt'?selectionRequestPrompt(prompt,'00000000-0000-4000-8000-000000000000'):prompt
  }
  start():StudyOffer {
    // A page remount starts a new run; close old requests and bound retained state.
    for(const [id,run] of this.runs) if(Date.now()-run.at>4*3600000 || this.runs.size>=20){run.current?.controller?.abort();this.runs.delete(id)}
    const id=randomUUID(),run:Run={seen:new Set(),easier:false,notebook:this.notebook(),at:Date.now()};this.runs.set(id,run);return this.choose(id,run)
  }
  next(id:string):StudyOffer {const run=this.getRun(id);if(run.current && run.current.state!=='done')throw new Error('先完成当前这张，或换一张。');return this.choose(id,run)}
  private choose(id:string,run:Run):StudyOffer {
    run.current?.controller?.abort()
    const context=this.context(run),settings=this.settings.get(),prepared=run.prepared
    const valid=Boolean(prepared&&Date.now()-prepared.at<120000&&JSON.stringify(prepared.settings)===JSON.stringify(settings)&&JSON.stringify(prepared.context)===JSON.stringify(context))
    const choice=valid?prepared!.choice:localStudyChoice(context),card=context.candidates.find(c=>c.card.id===choice.cardId)?.card,usedProvider=valid?settings.provider:'local'
    run.prepared=undefined
    const view:StudyOffer={runId:id,offerId:randomUUID(),card,activity:choice.activity??undefined,reason:choice.reason,requestedProvider:settings.provider,usedProvider,pendingAI:settings.provider!=='local'&&Boolean(card)}
    run.current={view,context,state:'preview',trace:{runId:id,offerId:view.offerId,requestedProvider:settings.provider,usedProvider,activity:view.activity??'learn',reason:view.reason,evidenceIds:choice.evidenceIds,selectorVersion:'compact-2',...(valid?{latencyMs:prepared!.latencyMs,...(settings.provider==='deepseek'?{model:settings.model}:{})}:{})}}
    return structuredClone(view)
  }
  async refine(id:string):Promise<StudyOffer> {
    const {run,offer}=this.getOffer(id)
    if(offer.state!=='preview' || !offer.view.pendingAI) return structuredClone(offer.view)
    if(offer.controller) return structuredClone(offer.view)
    const settings=this.settings.get(),controller=new AbortController();offer.controller=controller
    // Prepare a successor, never replace a card already visible to the learner.
    const future=()=>this.context({...run,seen:new Set([...run.seen,offer.view.card!.id]),easier:false,previousKind:offer.view.card!.kind,previousTitle:offer.view.card!.title})
    const context=future()
    if(!context.candidates.length){offer.view.pendingAI=false;offer.controller=undefined;return structuredClone(offer.view)}
    const started=Date.now(),timer=setTimeout(()=>controller.abort(),settings.provider==='chatgpt'?15000:8000)
    try {
      const prompt=buildSelectionPrompt(context,settings.prompt)
      const request=settings.provider==='deepseek'?this.ai.deepseek(prompt,settings.model,this.settings.key(),controller.signal):this.ai.chatgpt(prompt,controller.signal)
      const cancelled=new Promise<never>((_,reject)=>controller.signal.addEventListener('abort',()=>reject(new Error('选卡等待超时或已取消。')),{once:true}))
      const choice=validateStudyChoice(await Promise.race([request,cancelled]),context)
      if(controller.signal.aborted || run.current!==offer || this.notebook()!==run.notebook) return structuredClone(offer.view)
      if(JSON.stringify(this.settings.get())!==JSON.stringify(settings))throw new Error('选卡设置已变化。')
      if(JSON.stringify(future())!==JSON.stringify(context))throw new Error('候选卡片已经发生变化。')
      run.prepared={choice,context,settings,latencyMs:Date.now()-started,at:Date.now()}
    } catch {
      if(run.current===offer && offer.state==='preview') {
        const fallback=settings.provider==='deepseek'&&!settings.hasKey?'尚未设置 DeepSeek 密钥，先用本地安排。':'AI 暂时未能提供合适结果，先用本地安排。'
        offer.view.fallback=fallback;offer.trace.fallback=fallback;offer.trace.latencyMs=Date.now()-started
      }
    } finally {clearTimeout(timer);offer.view.pendingAI=false;offer.controller=undefined}
    return structuredClone(offer.view)
  }
  act(id:string,action:StudyAction):void {
    if(action==='viewed')throw new Error('查看卡片请使用对应入口。')
    const {run,offer}=this.getOffer(id)
    if(offer.state==='done') return
    if(!offer.view.card)throw new Error('目前没有需要复习的卡片。')
    if(action==='started' && offer.state!=='preview')return
    if(action==='revealed' && offer.state==='revealed')return
    if(action==='revealed' && offer.state!=='started')throw new Error('请先开始这张卡片。')
    if(action==='hinted' && offer.state!=='started')throw new Error('请先开始这张卡片。')
    if(action==='hinted' && offer.hinted)return
    if(action==='independent' && offer.hinted)throw new Error('本次已查看提示，请选择需要提示或轻量回顾。')
    if(['again','hint','independent'].includes(action) && offer.state!=='revealed')throw new Error('请先尝试并查看解释，再选择真实感受。')
    if(['easy','hard','read'].includes(action) && offer.state==='preview')throw new Error('请先开始这张卡片。')
    if(offer.view.activity==='learn' && ['again','hint','independent'].includes(action))throw new Error('这张先学习，不进行掌握自评。')
    this.notebook().recordStudy(offer.view.card.id,offer.view.card.revision,{...offer.trace,action})
    if(action==='started')offer.state='started'
    else if(action==='hinted')offer.hinted=true
    else if(action==='revealed')offer.state='revealed'
    else {offer.state='done';run.seen.add(offer.view.card.id);run.previousKind=offer.view.card.kind;run.previousTitle=offer.view.card.title;run.easier=action==='hard'||action==='again'||action==='hint'}
  }
  end(id:string):void {const run=this.runs.get(id);run?.current?.controller?.abort();this.runs.delete(id)}
  cancelAll():void {for(const id of this.runs.keys())this.end(id)}
}

export async function requestDeepSeekSelection(prompt:string,model:string,key:string,signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<unknown> {
  const response=await fetcher('https://api.deepseek.com/chat/completions',{method:'POST',redirect:'error',signal,headers:{'Content-Type':'application/json',Authorization:`Bearer ${key}`},body:JSON.stringify(deepSeekSelectionBody(prompt,model))})
  if(!response.ok)throw new Error(`DeepSeek 选卡请求未完成（${response.status}）。`)
  const text=await response.text();if(text.length>100000)throw new Error('选卡结果过长。')
  const data=JSON.parse(text) as {choices?:Array<{finish_reason?:string;message?:{content?:string}}>}
  const choice=data.choices?.[0]
  if(choice?.finish_reason!=='stop' || typeof choice.message?.content!=='string')throw new Error('选卡结果不完整。')
  return JSON.parse(choice.message.content)
}
