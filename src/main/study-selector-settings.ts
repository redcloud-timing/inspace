import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { saveSelectorSettingsSchema, selectorSettingsSchema, type SelectorSettingsView } from '../shared/study-selector'

const storedSchema = selectorSettingsSchema.extend({ encryptedKey:z.string().optional() })
export class StudySelectorSettings {
  constructor(private path:string, private crypto:{ encrypt:(value:string)=>Buffer; decrypt:(value:Buffer)=>string }) {}
  private read():z.infer<typeof storedSchema> {
    if(!existsSync(this.path)) return selectorSettingsSchema.parse({})
    try { return storedSchema.parse(JSON.parse(readFileSync(this.path,'utf8'))) } catch { throw new Error('选卡设置无法读取，原文件已保留。') }
  }
  get():SelectorSettingsView { const {encryptedKey,...settings}=this.read();return {...settings,hasKey:Boolean(encryptedKey)} }
  key():string { const key=this.read().encryptedKey; if(!key) throw new Error('尚未设置 DeepSeek 密钥。');try{return this.crypto.decrypt(Buffer.from(key,'base64'))}catch{throw new Error('DeepSeek 密钥无法解密，请在设置中重新保存。')} }
  save(input:z.infer<typeof saveSelectorSettingsSchema>):SelectorSettingsView {
    const {apiKey,clearKey,...settings}=saveSelectorSettingsSchema.parse(input)
    const previous=this.read()
    const encryptedKey=clearKey?undefined:apiKey?this.crypto.encrypt(apiKey).toString('base64'):previous.encryptedKey
    mkdirSync(dirname(this.path),{recursive:true});writeFileSync(`${this.path}.tmp`,JSON.stringify({...settings,...(encryptedKey?{encryptedKey}:{})}),'utf8');renameSync(`${this.path}.tmp`,this.path)
    return this.get()
  }
}
