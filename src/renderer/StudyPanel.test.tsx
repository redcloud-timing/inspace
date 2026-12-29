// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest'
import type {SpeakSubApi} from '../shared/types'
import type {StudyOffer} from '../shared/study-selector'
import {StudyPanel} from './StudyPanel'
import {StudySelectorSettings} from './StudySelectorSettings'

let container:HTMLDivElement,root:ReturnType<typeof createRoot>,offer:StudyOffer
beforeEach(()=>{
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true
  container=document.createElement('div');document.body.append(container);root=createRoot(container)
  offer={runId:'11111111-1111-4111-8111-111111111111',offerId:'22222222-2222-4222-8222-222222222222',card:{id:'33333333-3333-4333-8333-333333333333',title:'make time for',kind:'expression',explanation:'为某事腾出时间',goal:'表达主动安排时间',example:'I make time for reading.',personal:'',question:'',examplePinned:false,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),nextReviewAt:new Date().toISOString(),status:'learning',intervalDays:0,repetitions:0,revision:0},activity:'recall',reason:'先从这个表达开始。',requestedProvider:'local',usedProvider:'local',pendingAI:false}
  window.speaksub={study:{start:vi.fn(async()=>structuredClone(offer)),act:vi.fn(async()=>{}),end:vi.fn(async()=>{}),next:vi.fn(async()=>({...offer,card:undefined,reason:'现在可以休息。'})),settings:vi.fn(async()=>({provider:'local',model:'deepseek-flash',prompt:'选卡要求',hasKey:false})),saveSettings:vi.fn(async input=>({...input,hasKey:Boolean(input.apiKey)})),preview:vi.fn(async()=> '约定 JSON 与候选资料')}} as unknown as SpeakSubApi
})
afterEach(async()=>{await act(async()=>root.unmount());container.remove()})
const click=async(text:string)=>act(async()=>{[...container.querySelectorAll('button')].find(button=>button.textContent?.includes(text))!.click()})
const render=()=>act(async()=>{root.render(<StudyPanel onPractice={vi.fn()} onChanged={vi.fn()}/>);await Promise.resolve()})
describe('one-at-a-time study flow and selection settings',()=>{
  it('shows complete content immediately and remembers with one click',async()=>{
    await render();expect(container.textContent).toContain('make time for');expect(container.textContent).toContain('为某事腾出时间');expect(container.textContent).toContain('I make time for reading.')
    expect(container.textContent).not.toContain('开始这一张');expect(container.textContent).not.toContain('独立想起')
    await click('下一张');expect(window.speaksub.study.act).toHaveBeenLastCalledWith(offer.offerId,'remembered')
    expect(window.speaksub.study.next).toHaveBeenCalledWith(offer.runId);expect(container.textContent).toContain('暂无待复习卡片')
  })
  it('guards rapid clicks and does not repeat a saved outcome if next fails',async()=>{
    let finish!:()=>void;window.speaksub.study.act=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve}))
    window.speaksub.study.next=vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValueOnce({...offer,card:undefined})
    await render();const next=container.querySelector<HTMLButtonElement>('.study-next')!
    await act(async()=>{next.click();next.click()});expect(window.speaksub.study.act).toHaveBeenCalledTimes(1)
    await act(async()=>finish());expect(container.querySelector('[role="alert"]')).not.toBeNull()
    await click('下一张');expect(window.speaksub.study.act).toHaveBeenCalledTimes(1);expect(window.speaksub.study.next).toHaveBeenCalledTimes(2)
  })
  it('ignores a late AI recommendation for the visible card',async()=>{
    offer.pendingAI=true;offer.requestedProvider='deepseek';let finish!:(value:StudyOffer)=>void
    window.speaksub.study.refine=vi.fn(()=>new Promise<StudyOffer>(resolve=>{finish=resolve}))
    await render();await act(async()=>finish({...offer,card:{...offer.card!,title:'LATE REPLACEMENT'},usedProvider:'deepseek',pendingAI:false}))
    expect(container.textContent).not.toContain('LATE REPLACEMENT');expect(container.textContent).toContain('make time for')
    expect(window.speaksub.study.act).not.toHaveBeenCalled()
  })
  it('discards late audio after moving to another card',async()=>{
    offer.card={...offer.card!,kind:'word',wordDetails:{englishDefinition:'A dictionary meaning.',originalSentence:'This is the original.',sentenceTranslation:'这是原句。'}}
    let finish!:(value:any)=>void
    window.speaksub.trainer={tts:vi.fn(()=>new Promise(resolve=>{finish=resolve}))} as any
    await render();expect(container.textContent).toContain('A dictionary meaning.');expect(container.textContent).toContain('This is the original.');expect(container.textContent).not.toContain('I make time for reading.')
    await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="播放单词发音"]')!.click())
    expect(window.speaksub.trainer.tts).toHaveBeenCalledWith('make time for','en-GB','en-GB-SoniaNeural')
    await click('下一张');await act(async()=>finish({audio_b64:'AA==',mime:'audio/mpeg',marks:[]}))
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
  it('shows saveable provider settings and uses the same backend preview without exposing a stored key',async()=>{
    await act(async()=>root.render(<StudySelectorSettings disabled={false}/>))
    const select=container.querySelector('select')!
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(select,'deepseek');select.dispatchEvent(new Event('change',{bubbles:true}))})
    const key=container.querySelector<HTMLInputElement>('input[type="password"]')!
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(key,'qa-key');key.dispatchEvent(new Event('input',{bubbles:true}))})
    await act(async()=>{container.querySelector('details')!.open=true})
    await click('保存并预览完整选卡提示词')
    expect(window.speaksub.study.saveSettings).toHaveBeenCalledWith(expect.objectContaining({provider:'deepseek',apiKey:'qa-key'}))
    expect(key.value).toBe('');expect(container.textContent).toContain('约定 JSON 与候选资料')
  })
})
