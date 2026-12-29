import { describe,it,expect,vi } from 'vitest'
vi.mock('electron',()=>({BrowserWindow:vi.fn()}))
import { requestWebSelection } from './study-chatgpt'
import type { ReviewPage } from './web-review'
describe('separate ChatGPT selection request boundary',()=>{
  it('accepts only stable selection JSON after its own matching request',async()=>{
    let prompt='',requestId='',calls=0
    const choice={cardId:null,activity:null,reason:'没有适合的内容',evidenceIds:[]}
    const page:ReviewPage={send:async value=>{prompt=value;requestId=value.match(/SPEAKHUB_SELECT_([a-f0-9-]+)/)![1]},snapshot:async()=>{
      calls++;const messages=[{sourceMessageId:'old',speaker:'assistant',text:JSON.stringify({requestId:'old',selection:{cardId:'wrong'}})},{sourceMessageId:'request',speaker:'user',text:prompt}]
      if(calls>1)messages.push({sourceMessageId:'reply',speaker:'assistant',text:JSON.stringify({requestId,selection:choice})})
      return {messages,generating:calls<3}
    }}
    await expect(requestWebSelection(page,'只选卡',new AbortController().signal,{timeoutMs:200,stableMs:0,pollMs:1})).resolves.toEqual(choice)
    expect(prompt).not.toContain('复盘字段');expect(prompt).toContain('selection')
  })
  it('never sends an aborted selection and times out on unrelated or malformed responses',async()=>{
    const page:ReviewPage={send:vi.fn(async()=>{}),snapshot:async()=>({messages:[],generating:false})},controller=new AbortController();controller.abort()
    await expect(requestWebSelection(page,'p',controller.signal)).rejects.toThrow('取消');expect(page.send).not.toHaveBeenCalled()
    await expect(requestWebSelection(page,'p',new AbortController().signal,{timeoutMs:5,stableMs:0,pollMs:1})).rejects.toThrow('未及时')
  })
})
