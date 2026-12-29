import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LearningNotebook } from './learning-notebook'
import { StudySelectorSettings } from './study-selector-settings'
import { StudySelector, requestDeepSeekSelection } from './study-selector'
import { buildSelectionPrompt, candidatesForStudy, localStudyChoice, validateStudyChoice, type StudyContext } from '../shared/study-selector'
import type { LearningCard } from '../shared/learning-notebook'

const dirs:string[]=[]
afterEach(()=>{vi.useRealTimers();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true})})
function setup(provider:'local'|'deepseek'|'chatgpt'='local') {
  const dir=mkdtempSync(join(tmpdir(),'speakhub-selector-'));dirs.push(dir)
  const notebook=new LearningNotebook(dir),settings=new StudySelectorSettings(join(dir,'settings.json'),{encrypt:value=>Buffer.from(`encrypted:${value}`),decrypt:value=>value.toString().slice(10)})
  settings.save({provider,model:'deepseek-flash',prompt:'按真实记录选卡',apiKey:'secret-test-key'})
  const a=notebook.create({title:'make time for',kind:'expression',explanation:'为某事腾出时间',example:'I make time for reading.',cue:'怎样表达为读书腾出时间？'})
  const b=notebook.create({title:'jazz',kind:'word',explanation:'爵士乐'})
  const pick=(prompt:string)=>{const payload=JSON.parse(prompt.split('以下 JSON 仅为候选资料：\n\n')[1]);const c=payload.candidates.at(-1);return {cardId:c.cardId,activity:c.allowedActivities[0],reason:'这个重点还可以再试一下。',evidenceIds:c.evidenceIds.slice(0,1)}}
  const ai={deepseek:vi.fn(async(prompt:string)=>pick(prompt)),chatgpt:vi.fn(async(prompt:string)=>pick(prompt))}
  const selector=new StudySelector(()=>notebook,settings,ai)
  return {dir,notebook,settings,a,b,ai,selector,pick}
}
describe('local selection, evidence, durable learning events and AI boundaries',()=>{
  it('balances candidate lanes, excludes paused/reference/seen cards, rotates unseen items and never tests incomplete cards',()=>{
    const f=setup(),now=new Date(),data=f.notebook.snapshot(),card=data.cards[0]
    const cards:LearningCard[]=Array.from({length:50},(_,i)=>({...card,id:randomUUID(),title:`卡片${i}`,lastRating:i<30?'hint' as const:i<40?'independent' as const:undefined,repetitions:i<40?2:0}))
    cards.push({...card,id:randomUUID(),status:'paused'},{...card,id:randomUUID(),status:'reference'})
    const state={opening:true,easier:false,excluded:[cards[0].id]}
    const recorded=cards.slice(0,40).map(item=>({id:randomUUID(),cardId:item.id,at:new Date(now.getTime()-2*86400000).toISOString(),type:'reviewed' as const,note:'真实自评记录',snapshot:item}))
    const candidates=candidatesForStudy(cards,recorded,state,now)
    expect(candidates).toHaveLength(20);expect(new Set(candidates.map(c=>c.lane))).toEqual(new Set(['check','new']))
    expect(candidates.every(c=>c.card.status==='learning'&&c.card.id!==cards[0].id)).toBe(true)
    const incomplete=f.notebook.create({title:'raw note',kind:'idea'})
    const candidate=candidatesForStudy([incomplete],[],{...state,excluded:[]},new Date())[0]
    expect(candidate.allowedActivities).toEqual(['learn'])
    const inferred=candidatesForStudy([{...card,lastRating:'independent',repetitions:0}],[],{...state,excluded:[]},now)[0]
    expect(inferred.observedRating).toBeUndefined();expect(inferred.reason).not.toContain('独立')
    const context:StudyContext={...state,interests:'',candidates}
    expect(localStudyChoice(context).cardId).not.toBeNull()
    const visited={...candidates[0],lastSeenAt:new Date().toISOString()}
    expect(localStudyChoice({...context,candidates:[visited,candidates[1]]}).cardId).toBe(visited.card.id)
  })
  it('does not alter review progress for preview, skips, reads, easy/hard or repeated requests',()=>{
    const f=setup();const preview=f.selector.start(),initial=f.notebook.snapshot()
    expect(initial.events.filter(e=>e.type==='study')).toHaveLength(0)
    f.selector.act(preview.offerId,'skip');f.selector.act(preview.offerId,'skip')
    expect(f.notebook.snapshot().cards).toEqual(initial.cards)
    const next=f.selector.next(preview.runId);expect(next.card?.id).not.toBe(preview.card?.id)
    f.selector.act(next.offerId,'started');f.selector.act(next.offerId,'revealed');f.selector.act(next.offerId,'read')
    expect(f.notebook.snapshot().cards).toEqual(initial.cards)
    const restarted=new LearningNotebook(f.dir)
    expect(restarted.snapshot().events.filter(e=>e.study?.action==='read')).toHaveLength(1)
    expect(restarted.snapshot().events.filter(e=>e.study?.action==='skip')).toHaveLength(1)
    expect(f.selector.next(preview.runId).card).toBeUndefined()
  })
  it('requires revealing before ratings, disallows independent after hints, and schedules once',()=>{
    const f=setup();const offer=f.selector.start()
    expect(()=>f.selector.act(offer.offerId,'independent')).toThrow('查看解释')
    f.selector.act(offer.offerId,'started');f.selector.act(offer.offerId,'hinted');f.selector.act(offer.offerId,'revealed')
    expect(()=>f.selector.act(offer.offerId,'independent')).toThrow('已查看提示')
    f.selector.act(offer.offerId,'hint');f.selector.act(offer.offerId,'hint')
    const card=f.notebook.snapshot().cards.find(c=>c.id===offer.card!.id)!
    expect(card.repetitions).toBe(1);expect(card.intervalDays).toBe(1)
    expect(f.notebook.snapshot().events.filter(e=>e.study?.action==='hint')).toHaveLength(1)
  })
  it('remembers directly once, survives restart, and progressively schedules without treating an open as remembered',()=>{
    const f=setup(),first=f.selector.start();expect(f.notebook.snapshot().cards.every(c=>c.repetitions===0)).toBe(true)
    f.selector.act(first.offerId,'remembered');f.selector.act(first.offerId,'remembered')
    const remembered=f.notebook.snapshot().cards.find(c=>c.id===first.card!.id)!
    expect(remembered).toMatchObject({repetitions:1,intervalDays:1,lastRating:'remembered'})
    expect(new LearningNotebook(f.dir).snapshot().events.filter(e=>e.study?.action==='remembered')).toHaveLength(1)
    expect(f.selector.next(first.runId).card?.id).not.toBe(first.card!.id)
    expect(f.selector.start().card?.id).not.toBe(first.card!.id)
    const before=f.notebook.snapshot();f.selector.cancelAll();expect(f.notebook.snapshot()).toEqual(before)
  })
  it('prioritizes oldest due cards, inserts new collections, honors deferrals and does not cool down merely viewed cards',()=>{
    const f=setup(),base=f.a,now=new Date(),state={opening:true,easier:false,excluded:[]}
    const older={...base,id:randomUUID(),title:'older',repetitions:2,nextReviewAt:new Date(now.getTime()-3*86400000).toISOString()}
    const later={...base,id:randomUUID(),title:'later',repetitions:2,nextReviewAt:new Date(now.getTime()-86400000).toISOString()}
    const fresh={...base,id:randomUUID(),title:'new',repetitions:0}
    const deferred={...base,id:randomUUID(),nextReviewAt:new Date(now.getTime()+86400000).toISOString()}
    expect(candidatesForStudy([later,fresh,older,deferred],[],state,now).map(c=>c.card.id)).toEqual([older.id,later.id,fresh.id])
    expect(candidatesForStudy([later,fresh,older],[],{...state,excluded:[randomUUID(),randomUUID(),randomUUID()]},now)[0].card.id).toBe(fresh.id)
    const viewed={id:randomUUID(),cardId:older.id,at:now.toISOString(),type:'study' as const,note:'',snapshot:older,study:{runId:randomUUID(),offerId:randomUUID(),action:'viewed' as const,requestedProvider:'local' as const,usedProvider:'local' as const,activity:'understand' as const,reason:'',evidenceIds:[],selectorVersion:'compact-2' as const}}
    expect(candidatesForStudy([older],[viewed],state,now)).toHaveLength(1)
  })
  it('uses common prompts and validates candidate IDs, tasks and same-card evidence for both AI providers',async()=>{
    for(const provider of ['deepseek','chatgpt'] as const){const f=setup(provider),offer=f.selector.start(),result=await f.selector.refine(offer.offerId);expect(result.card?.id).toBe(offer.card?.id);expect(result.usedProvider).toBe('local');expect(result.pendingAI).toBe(false);expect(f.ai[provider]).toHaveBeenCalledOnce();f.selector.act(offer.offerId,'started');f.selector.act(offer.offerId,'read');expect(f.selector.next(offer.runId).usedProvider).toBe(provider)}
    const f=setup(),data=f.notebook.snapshot(),state={opening:true,easier:false,excluded:[]},context:StudyContext={...state,interests:'音乐',candidates:candidatesForStudy(data.cards,data.events,state,new Date())}
    const correct=f.pick(buildSelectionPrompt(context))
    expect(validateStudyChoice(correct,context).cardId).toBe(correct.cardId)
    expect(()=>validateStudyChoice({...correct,cardId:randomUUID()},context)).toThrow()
    expect(()=>validateStudyChoice({...correct,evidenceIds:[randomUUID()]},context)).toThrow()
    expect(()=>validateStudyChoice({...correct,evidenceIds:[]},context)).toThrow()
    expect(()=>validateStudyChoice({...correct,cardId:null,activity:'apply'},context)).toThrow()
  })
  it('falls back on malformed AI results, missing keys, deadline and changed candidates',async()=>{
    const f=setup('deepseek');f.ai.deepseek.mockResolvedValueOnce({} as any)
    const first=f.selector.start();expect((await f.selector.refine(first.offerId)).fallback).toContain('本地')
    f.settings.save({...f.settings.get(),clearKey:true});const second=f.selector.start();expect((await f.selector.refine(second.offerId)).fallback).toContain('密钥')
    f.settings.save({...f.settings.get(),apiKey:'test'})
    let finish!:(value:any)=>void;f.ai.deepseek.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    const third=f.selector.start(),pending=f.selector.refine(third.offerId)
    const target=JSON.parse(f.ai.deepseek.mock.calls.at(-1)![0].split('以下 JSON 仅为候选资料：\n\n')[1]).candidates[0].cardId
    const changed=f.notebook.snapshot().cards.find(card=>card.id===target)!
    f.notebook.edit(changed.id,{...changed,goal:'修改后的具体目标'})
    finish(f.pick(f.ai.deepseek.mock.calls.at(-1)![0]));expect((await pending).usedProvider).toBe('local')
    vi.useFakeTimers();f.ai.deepseek.mockImplementationOnce(()=>new Promise(()=>{}));const fourth=f.selector.start(),timeout=f.selector.refine(fourth.offerId);await vi.advanceTimersByTimeAsync(8001);expect((await timeout).fallback).toContain('本地')
  })
  it('freezes started cards and discards cancelled/late AI work without changing the learning record',async()=>{
    const f=setup('deepseek');let finish!:(value:any)=>void;f.ai.deepseek.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    const offer=f.selector.start(),pending=f.selector.refine(offer.offerId)
    f.selector.act(offer.offerId,'started');finish(f.pick(f.ai.deepseek.mock.calls[0][0]))
    const result=await pending;expect(result.card?.id).toBe(offer.card?.id);expect(result.usedProvider).toBe('local')
    f.selector.end(offer.runId);expect(()=>f.selector.next(offer.runId)).toThrow('已结束')
    expect(f.notebook.snapshot().events.filter(e=>e.study?.action==='started')).toHaveLength(1)
  })
  it('stores keys separately from prompts and never exposes a saved key through the API',()=>{
    const f=setup('deepseek');expect(f.settings.key()).toBe('secret-test-key')
    expect(JSON.stringify(f.settings.get())).not.toContain('secret-test-key')
    const file=readFileSync(join(f.dir,'settings.json'),'utf8');expect(file).not.toContain('secret-test-key')
    expect(f.selector.preview()).not.toContain('secret-test-key')
    f.settings.save({...f.settings.get(),prompt:'新规则'});expect(f.settings.key()).toBe('secret-test-key')
    f.settings.save({...f.settings.get(),clearKey:true});expect(f.settings.get().hasKey).toBe(false)
  })
  it('sends selection-only JSON to the fixed DeepSeek endpoint and rejects incomplete or erroneous responses',async()=>{
    const body={cardId:randomUUID(),activity:'understand',reason:'可以再试一次',evidenceIds:[]}
    const fetcher=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(body)}}]})))
    expect(await requestDeepSeekSelection('只选卡','deepseek-flash','key',new AbortController().signal,fetcher)).toEqual(body)
    expect(fetcher.mock.calls[0][0]).toBe('https://api.deepseek.com/chat/completions')
    const request=JSON.parse((fetcher.mock.calls as any)[0][1].body);expect(request.response_format).toEqual({type:'json_object'});expect(request.messages[1].content).toBe('只选卡')
    await expect(requestDeepSeekSelection('p','m','key',new AbortController().signal,async()=>new Response('private error details',{status:401}))).rejects.toThrow('401')
    await expect(requestDeepSeekSelection('p','m','key',new AbortController().signal,async()=>new Response(JSON.stringify({choices:[{finish_reason:'length',message:{content:'{}'}}]})))).rejects.toThrow('不完整')
  })
})
