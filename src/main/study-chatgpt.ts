import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { ChatGPTAutomation } from './chatgpt-automation'
import { chromeCompatibleUserAgent, isAllowedConnectionUrl } from './connection-navigation'
import { reviewPage, type ReviewPage } from './web-review'
import { selectionRequestPrompt } from '../shared/study-selector'

export async function requestWebSelection(page:ReviewPage,prompt:string,signal:AbortSignal,options:{timeoutMs?:number;stableMs?:number;pollMs?:number}={}):Promise<unknown> {
  const requestId=randomUUID(),marker=`SPEAKHUB_SELECT_${requestId}`
  if(signal.aborted)throw new Error('选卡已取消。')
  await page.send(selectionRequestPrompt(prompt,requestId))
  const deadline=Date.now()+(options.timeoutMs??12000);let previous='';let stableSince=Date.now()
  while(Date.now()<deadline&&!signal.aborted){
    const snapshot=await page.snapshot();let index=-1
    snapshot.messages.forEach((message,i)=>{if(message.speaker==='user'&&message.text.includes(marker))index=i})
    const reply=index<0?undefined:snapshot.messages.slice(index+1).find(message=>message.speaker==='assistant')
    if(reply?.text!==previous){previous=reply?.text??'';stableSince=Date.now()}
    if(reply&&!snapshot.generating&&Date.now()-stableSince>=(options.stableMs??700)){
      try {const value=JSON.parse(reply.text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));if(value.requestId===requestId&&value.selection)return value.selection}catch{/* Await complete matching JSON. */}
    }
    await new Promise(resolve=>setTimeout(resolve,options.pollMs??300))
  }
  throw new Error('ChatGPT 选卡未及时完成。')
}

/** Separate contents, shared authenticated partition. Never navigates the practice chat. */
export async function requestChatGPTSelection(prompt:string,signal:AbortSignal,partition:string):Promise<unknown> {
  if(signal.aborted)throw new Error('选卡已取消。')
  const window=new BrowserWindow({width:1000,height:760,show:false,skipTaskbar:true,title:'SpeakHub 复习选卡',webPreferences:{partition,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
  const contents=window.webContents
  contents.setUserAgent(chromeCompatibleUserAgent(process.versions.chrome))
  contents.setAudioMuted(true)
  contents.setWindowOpenHandler(()=>({action:'deny'}))
  contents.on('will-navigate',(event,url)=>{if(!isAllowedConnectionUrl(url))event.preventDefault()})
  const close=()=>{if(!window.isDestroyed())window.destroy()}
  signal.addEventListener('abort',close,{once:true})
  try {
    await contents.loadURL('https://chatgpt.com/')
    if(signal.aborted)throw new Error('选卡已取消。')
    const automation=new ChatGPTAutomation(contents)
    const blocker=await automation.pageBlocker();if(blocker)throw new Error(blocker)
    return await requestWebSelection(reviewPage(contents),prompt,signal)
  } finally {signal.removeEventListener('abort',close);close()}
}
