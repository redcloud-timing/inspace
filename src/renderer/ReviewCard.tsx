import { useEffect, useRef, useState } from 'react'
import type { LearningCard } from '../shared/learning-notebook'
import { userFacingError } from '../shared/user-facing-error'
import { cardAudioAccent, cardAudioVoice } from '../shared/card-audio'
import './study.css'
import { annotationWords } from '../shared/text-annotation'
import './text-annotation.css'
import { DictionaryPopover } from './DictionaryPopover'

function Speaker() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/></svg> }
function Highlight({text,word,selected}:{text:string;word:string;selected?:number[]}) {
  if(selected?.length){
    const tokens=annotationWords(text);let cursor=0
    const parts=tokens.map((t,i)=>{const gap=text.slice(cursor,t.start);cursor=t.end;return <span key={i}>{gap}{selected.includes(i)?<mark>{t.text}</mark>:t.text}</span>})
    return <>{parts}{text.slice(cursor)}</>
  }
  if(!word.trim())return <>{text}</>
  const parts=text.split(new RegExp(`(${word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')})`,'ig'))
  return <>{parts.map((part,i)=>i%2?<mark key={i}>{part}</mark>:part)}</>
}
export function ReviewCard({card,onAI,onNext,disabled=false,aiLabel='与 ChatGPT 深入学习当前卡片'}:{card:LearningCard;onAI:()=>void;onNext?:()=>void;disabled?:boolean;aiLabel?:string}) {
  const [audioMessage,setAudioMessage]=useState(''),[playing,setPlaying]=useState(false)
  const [dictionaryOpen,setDictionaryOpen]=useState(false)
  const generation=useRef(0),audio=useRef<HTMLAudioElement|undefined>(undefined),url=useRef(''),cache=useRef(new Map<string,{audio_b64:string;mime:string}>())
  const stop=()=>{generation.current++;audio.current?.pause();audio.current=undefined;if(url.current){URL.revokeObjectURL(url.current);url.current=''};window.speechSynthesis?.cancel();setPlaying(false)}
  useEffect(()=>{setAudioMessage('');setDictionaryOpen(false);return stop},[card.id,card.revision])
  const speak=async(text:string)=>{
    stop();setAudioMessage('');setPlaying(true);const token=generation.current
    try {
      let data=cache.current.get(text)
      if(!data){
        let timeout:ReturnType<typeof setTimeout>|undefined
        try{data=await Promise.race([window.speaksub.trainer.tts(text,cardAudioAccent,cardAudioVoice),new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(new Error('朗读等待超时。')),12000)})])}finally{clearTimeout(timeout)}
        if(token!==generation.current)return
        if(cache.current.size>=12)cache.current.delete(cache.current.keys().next().value!)
        cache.current.set(text,data)
      }
      if(token!==generation.current)return
      const bytes=Uint8Array.from(atob(data.audio_b64),c=>c.charCodeAt(0))
      url.current=URL.createObjectURL(new Blob([bytes],{type:data.mime}));const player=new Audio(url.current);audio.current=player
      player.onended=()=>{if(token===generation.current)setPlaying(false)}
      player.onerror=()=>{if(token===generation.current){setPlaying(false);setAudioMessage('朗读失败，请重试。')}}
      await player.play()
    }catch(reason){
      if(token!==generation.current)return
      const synthesis=window.speechSynthesis,voice=synthesis?.getVoices().find(v=>v.lang==='en-GB')??synthesis?.getVoices().find(v=>/^en[-_]/i.test(v.lang))
      if(!synthesis||!voice){setPlaying(false);setAudioMessage(userFacingError(reason,'朗读暂不可用。'));return}
      audio.current?.pause();if(url.current){URL.revokeObjectURL(url.current);url.current=''}
      const utterance=new SpeechSynthesisUtterance(text);utterance.lang=voice.lang;utterance.voice=voice;utterance.rate=.9
      utterance.onend=()=>{if(token===generation.current)setPlaying(false)}
      utterance.onerror=()=>{if(token===generation.current){setPlaying(false);setAudioMessage('系统英语朗读失败。')}}
      setAudioMessage('使用系统英语语音');synthesis.speak(utterance)
    }
  }
  const details=card.wordDetails,sentence=details?.originalSentence||card.example
  const prefix=details?.partOfSpeech
  const meaning=prefix?card.explanation.replace(new RegExp(`^${prefix.replace(/\./g,'\\.')}\\s*`,'i'),''):card.explanation
  return <article className={`study-card ${card.kind==='word'?'study-word-card':''}`} aria-label="复习卡片">
    <header className="study-card-header"><div className="study-card-title"><h2>{card.title}</h2>{card.kind==='word'&&<button type="button" className="study-sound" aria-label="播放单词发音" aria-busy={playing} disabled={disabled} onClick={()=>void speak(card.title)}><Speaker/></button>}<button type="button" className="study-dict-toggle" aria-expanded={dictionaryOpen} aria-label="用本地词典查看当前词条" onClick={()=>setDictionaryOpen(open=>!open)}>{dictionaryOpen?'收起词典':'本地词典'}</button></div><button type="button" className="study-ai" aria-label={aiLabel} disabled={disabled} onClick={()=>{stop();onAI()}}><span aria-hidden="true">✧</span> AI</button></header>
    <div className="study-card-content">
      {details?.phonetic&&<p className="study-phonetic">/{details.phonetic.replace(/^\/+|\/+$/g,'')}/</p>}
      {meaning&&<p className="study-meaning">{prefix&&<span>{prefix}</span>}{meaning}</p>}
      {details?.englishDefinition&&<p className="study-definition" title={details.definitionSource}>{details.englishDefinition}</p>}
      {sentence&&<section className="study-original" aria-label={details?.originalSentence?'收藏原句':'例句'}><div><p><Highlight text={sentence} word={card.title} selected={details?.originalSentence ? card.sourceSelection?.words : undefined}/></p><button type="button" className="study-sound" aria-label="朗读句子" disabled={disabled} onClick={()=>void speak(sentence)}><Speaker/></button></div>{details?.sentenceTranslation&&<p className="study-translation">{details.sentenceTranslation}</p>}</section>}
      {card.annotation&&<p className="study-annotation" aria-label="我的批注">{card.annotation}</p>}
      {audioMessage&&<p className="study-audio-message" role="status">{audioMessage}</p>}
      {dictionaryOpen&&<DictionaryPopover key={`${card.id}-${card.revision}`} query={card.title} sentence={sentence} onClose={()=>setDictionaryOpen(false)} className="review-dictionary"/>}
    </div>
    {onNext&&<footer className="study-card-footer"><button type="button" className="study-next" disabled={disabled} onClick={()=>{stop();onNext()}}>下一张 <span aria-hidden="true">→</span></button></footer>}
  </article>
}
