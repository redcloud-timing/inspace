// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { VideoTrainer, parseTrainerTime } from './VideoTrainer'
import type { SpeakSubApi } from '../shared/types'
import type { TrainerMaterial } from '../shared/trainer'
import { defaultTrainerNetworkSettings } from '../shared/trainer-task'

let container: HTMLDivElement, root: ReturnType<typeof createRoot>
let material: TrainerMaterial
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  material = { id: 'material', title: 'A real video', kind: 'video', audio: 'audio.mp3', offset: 10, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    sentences: [{ id: 'one', text: 'What are you up to?', start: 1, end: 2 }, { id: 'two', text: 'Not much.', start: 2, end: 4 }],
    progress: { index: 0, mode: 'blind', rate: 1, accent: 'en-US', voice: 'en-US-AvaNeural', loop: false } }
  window.speaksub = { trainer: { list: vi.fn(async () => ({ materials: [material], attempts: [] })), health: vi.fn(async () => ({ ok: true, azure: false, ffmpeg: true })), voices: vi.fn(async () => ({})), progress: vi.fn(async () => {}), segment: vi.fn(async () => ['what', 'are', 'you', 'up', 'to']), attempt: vi.fn(async () => ({})), favorite: vi.fn(async () => {}), record: vi.fn() }, getMicrophoneInput: vi.fn(async () => ({ deviceId: '', label: '', labelIndex: 0 })) } as unknown as SpeakSubApi
  Object.assign(window.speaksub.trainer, { networkSettings: vi.fn(async () => ({ ...defaultTrainerNetworkSettings })), saveNetworkSettings: vi.fn(async value => value), taskProgress: vi.fn(async () => undefined) })
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks() })
const fillField = (label: string, value: string) => {
  const field = container.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}
const render = async (initial = true) => {
  await act(async () => { root.render(<VideoTrainer initial={initial ? { materialId: material.id } : undefined} onLearning={() => {}}/>); await Promise.resolve() })
  if (!initial) await act(async () => fillField('视频链接', 'https://example.test/video'))
}
const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(label))!

describe('video trainer interactions', () => {
  it('captures a phrase or exact sentence with its own material source in the existing workout', async () => {
    window.speaksub.saveTextAnnotation = vi.fn(async () => ({ id: 'annotation' })) as any
    await render(); await act(async () => button('精听').click()); await act(async () => button('批注').click())
    const pick = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('.annotation-word')].find(b => b.textContent === label)!
    await act(async () => { pick('up').click(); pick('to').click() })
    await act(async () => button('保存收藏').click())
    expect(window.speaksub.saveTextAnnotation).toHaveBeenCalledWith(expect.objectContaining({ source: { type: 'material', materialId: 'material', sentenceId: 'one' }, words: [3, 4], wholeSentence: false }))
    await act(async () => button('批注').click()); await act(async () => button('选整句').click()); await act(async () => button('保存收藏').click())
    expect(window.speaksub.saveTextAnnotation).toHaveBeenLastCalledWith(expect.objectContaining({ words: [0, 1, 2, 3, 4], wholeSentence: true }))
  })
  it('keeps video original audio and hides the answer until dictation is checked', async () => {
    await render()
    expect(container.textContent).not.toContain('What are you up to?')
    expect(button('播放原声')).toBeDefined()
    await act(async () => {
      const area = container.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'whatareyouupto')
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('对比答案').click())
    expect(container.textContent).toContain('100% 听写匹配')
    expect(window.speaksub.trainer.attempt).toHaveBeenCalledWith(expect.objectContaining({ materialId: 'material', sentenceId: 'one', engine: 'dictation' }))
    await act(async () => button('下一句').click())
    expect(window.speaksub.trainer.progress).toHaveBeenLastCalledWith('material', expect.objectContaining({ index: 1 }))
    expect(container.textContent).not.toContain('100%')
  })
  it('saves material favorites without needing an active conversation', async () => {
    await render(); await act(async () => button('精听').click()); await act(async () => button('收藏当前句').click())
    expect(window.speaksub.trainer.favorite).toHaveBeenCalledWith('material', 'one', undefined)
    expect(container.textContent).toContain('保留原文和视频来源')
  })
  it('reports a media failure after metadata has loaded and playback has begun', async () => {
    const player = document.createElement('audio')
    Object.defineProperty(player, 'readyState', { value: 1 })
    player.play = vi.fn(async () => {})
    player.pause = vi.fn()
    player.load = vi.fn()
    vi.spyOn(window, 'Audio').mockImplementation(function () { return player })
    window.speaksub.trainer.media = vi.fn(async () => 'speakhub-media://trainer/test.mp3')
    await render()
    await act(async () => button('播放原声').click())
    expect(button('暂停')).toBeDefined()
    await act(async () => player.dispatchEvent(new Event('error')))
    expect(container.textContent).toContain('音频无法播放')
    expect(button('播放原声')).toBeDefined()
  })
  it('plays the selected sentence after completing playback of the previous sentence', async () => {
    const players: HTMLAudioElement[] = []
    vi.spyOn(window, 'Audio').mockImplementation(function () {
      const player = document.createElement('audio')
      Object.defineProperty(player, 'readyState', { value: 1 })
      player.play = vi.fn(async () => {}); player.pause = vi.fn(); player.load = vi.fn()
      players.push(player); return player
    })
    window.speaksub.trainer.media = vi.fn(async () => 'speakhub-media://trainer/test.mp3')
    await render(); await act(async () => button('精听').click())
    await act(async () => button('播放原声').click())
    await act(async () => players[0].dispatchEvent(new Event('ended')))
    await act(async () => {
      const select = container.querySelector<HTMLSelectElement>('[aria-label="跳到句子"]')!
      select.value = '1'; select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(container.querySelector('.vt-sentence .annotation-body')?.textContent).toBe('Not much.')
    await act(async () => button('播放原声').click())
    expect(players[1].currentTime).toBe(2)
  })
  it('trains and plays a whole natural sentence while keeping its playable chunks out of the navigation', async () => {
    material.progress.mode = 'listen'
    material.sentences = [
      { id: 'a1', text: 'What are you', start: 1, end: 2.5, sentenceIndex: 0, sentencePart: 1, sentencePartCount: 2 },
      { id: 'a2', text: 'up to?', start: 2.5, end: 4, sentenceIndex: 0, sentencePart: 2, sentencePartCount: 2 },
      { id: 'b', text: 'Not much.', start: 5, end: 7, sentenceIndex: 1, sentencePart: 1, sentencePartCount: 1 }
    ]
    const players: HTMLAudioElement[] = []
    let tick: FrameRequestCallback | undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { tick = callback; return 1 })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    vi.spyOn(window, 'Audio').mockImplementation(function () {
      const player = document.createElement('audio')
      Object.defineProperty(player, 'readyState', { value: 1 })
      player.play = vi.fn(async () => {}); player.pause = vi.fn(); player.load = vi.fn()
      players.push(player); return player
    })
    window.speaksub.trainer.media = vi.fn(async () => 'speakhub-media://trainer/test.mp3')
    await render()
    const select = () => container.querySelector<HTMLSelectElement>('[aria-label="跳到句子"]')!
    expect(container.querySelector('.vt-sentence .annotation-body')?.textContent).toBe('What are you up to?')
    expect([...select().options].map(option => [option.value, option.textContent])).toEqual([['0', '1'], ['2', '2']])
    expect(container.textContent).toContain('播放时分 2 段')
    await act(async () => button('播放原声').click())
    expect(players[0].currentTime).toBe(0.88)
    players[0].currentTime = 2.7
    await act(async () => { tick?.(16) })
    expect(container.querySelector('.vt-word.active')?.textContent).toBe('up')
    await act(async () => button('下一句').click())
    expect(window.speaksub.trainer.progress).toHaveBeenLastCalledWith('material', expect.objectContaining({ index: 2 }))
    expect(container.querySelector('.vt-sentence .annotation-body')?.textContent).toBe('Not much.')
    expect(select().value).toBe('2')
    await act(async () => button('上一句').click())
    expect(window.speaksub.trainer.progress).toHaveBeenLastCalledWith('material', expect.objectContaining({ index: 0 }))
    await act(async () => button('收藏当前句').click())
    expect(window.speaksub.trainer.favorite).toHaveBeenCalledWith('material', 'a1', undefined)
    await act(async () => button('批注').click())
    expect(container.querySelectorAll('.annotation-word')).toHaveLength(5)
  })
  it('stops a late microphone grant after leaving the page, without submitting a recording', async () => {
    let grant!: (value: MediaStream) => void
    const stop = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => new Promise(resolve => { grant = resolve }) } })
    await render(); await act(async () => button('录音跟读').click()); await act(async () => button('开始录音').click())
    await act(async () => root.render(<div>left page</div>))
    await act(async () => { grant({ getTracks: () => [{ stop }] } as unknown as MediaStream); await Promise.resolve() })
    expect(stop).toHaveBeenCalledOnce(); expect(window.speaksub.trainer.record).not.toHaveBeenCalled()
  })
  it('validates time fields before submitting an extraction', () => {
    expect(parseTrainerTime('1:02:03')).toBe(3723)
    expect(parseTrainerTime('90.5')).toBe(90.5)
    expect(parseTrainerTime('')).toBeUndefined()
    expect(() => parseTrainerTime('1:75')).toThrow()
  })
  it('submits digit-only times as minutes and seconds without requiring typed colons or blur', async () => {
    window.speaksub.trainer.importVideo = vi.fn(async () => material)
    await render(false)
    const fill = (label: string, value: string) => {
      const field = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => { fill('视频链接', 'https://www.youtube.com/watch?v=vDrhSXHOte0'); fill('截取开始时间', '223'); fill('截取结束时间', '10203') })
    await act(async () => container.querySelector('.vt-import form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(window.speaksub.trainer.importVideo).toHaveBeenCalledWith(expect.objectContaining({ start: 143, end: 3723 }))
  })
  it('reveals network recovery after an import failure and retries the same video request', async () => {
    window.speaksub.trainer.importVideo = vi.fn().mockRejectedValueOnce(new Error('视频下载连接失败。')).mockResolvedValueOnce(material)
    await render(false)
    expect(container.querySelector<HTMLDetailsElement>('.vt-network')?.hidden).toBe(true)
    await act(async () => container.querySelector('.vt-import form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(container.querySelector<HTMLDetailsElement>('.vt-network')?.hidden).toBe(false)
    expect(container.textContent).toContain('视频下载连接失败')
    await act(async () => button('重试导入').click())
    expect(window.speaksub.trainer.importVideo).toHaveBeenCalledTimes(2)
    expect(container.querySelector<HTMLDetailsElement>('.vt-network')?.hidden).toBe(true)
    expect(container.querySelector('.vt-title')?.textContent).toBe(material.title)
    expect(container.textContent).not.toContain('重新分句')
    expect(button('上一句').disabled).toBe(true)
    await act(async () => button('下一句').click())
    expect(button('下一句').disabled).toBe(true)
    expect(container.querySelector<HTMLSelectElement>('[aria-label="跳到句子"]')?.value).toBe('1')
  })
  it('normalizes YouTube shares and retries the edited URL and interval', async () => {
    const api = window.speaksub.trainer
    api.importVideo = vi.fn().mockRejectedValueOnce(new Error('需要登录验证')).mockResolvedValueOnce(material)
    await render(false)
    await act(async () => fillField('视频链接', 'youtu.be/vDrhSXHOte0?si=tracking&t=1m2s'))
    await act(async () => button('从 1:02 练 1 分钟').click())
    await act(async () => button('提取原声').click())
    expect(api.importVideo).toHaveBeenCalledWith({ url:'https://www.youtube.com/watch?v=vDrhSXHOte0', start:62, end:122, vocals:false })
    await act(async () => { fillField('视频链接', 'https://m.youtube.com/shorts/jNQXAC9IVRw'); fillField('截取开始时间', ''); fillField('截取结束时间','15') })
    await act(async () => button('重试导入').click())
    expect(api.importVideo).toHaveBeenLastCalledWith({ url:'https://www.youtube.com/watch?v=jNQXAC9IVRw', start:0, end:15, vocals:false })
    expect(container.querySelector('.vt-title')?.textContent).toBe(material.title)
  })
  it('completes a site login and submits the edited data exactly once', async () => {
    const api = window.speaksub.trainer
    const state = { site:'youtube' as const, label:'YouTube', saved:false, active:false }
    api.videoLoginState = vi.fn(async () => state)
    api.cancelVideoLogin = vi.fn(async () => {})
    api.beginVideoLogin = vi.fn(async () => ({ ...state, active:true }))
    api.completeVideoLogin = vi.fn(async () => ({ ...state, saved:true }))
    api.importVideo = vi.fn().mockRejectedValueOnce(new Error('需要登录验证')).mockResolvedValueOnce(material)
    await render(false)
    await act(async () => fillField('视频链接','https://youtu.be/vDrhSXHOte0'))
    await act(async () => button('提取原声').click())
    await act(async () => fillField('截取结束时间','30'))
    await act(async () => button('登录视频网站').click())
    await act(async () => button('完成登录并重试').click())
    expect(api.importVideo).toHaveBeenCalledTimes(2)
    expect(api.importVideo).toHaveBeenLastCalledWith({ url:'https://www.youtube.com/watch?v=vDrhSXHOte0', start:0, end:30, vocals:false })
    expect(container.querySelector('.vt-title')?.textContent).toBe(material.title)
  })
  it('keeps invalid ranges and playlist-only addresses out of network recovery', async () => {
    window.speaksub.trainer.importVideo = vi.fn()
    await render(false)
    await act(async () => fillField('视频链接', 'https://youtube.com/playlist?list=abc'))
    await act(async () => button('提取原声').click())
    expect(container.textContent).toContain('单个 YouTube')
    await act(async () => { fillField('视频链接', 'https://youtu.be/vDrhSXHOte0'); fillField('截取开始时间','28') })
    await act(async () => button('提取原声').click())
    expect(container.textContent).toContain('晚于开始')
    expect(window.speaksub.trainer.importVideo).not.toHaveBeenCalled()
    expect(container.querySelector<HTMLDetailsElement>('.vt-network')?.hidden).toBe(true)
  })
  it('validates and saves the explicit proxy and progress preference', async () => {
    window.speaksub.trainer.importVideo=vi.fn(async()=>{throw new Error('网络连接失败。')})
    await render(false)
    await act(async()=>container.querySelector('.vt-import form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})))
    expect(container.querySelector<HTMLDetailsElement>('.vt-network')?.hidden).toBe(false)
    await act(async () => {
      const field=container.querySelector<HTMLSelectElement>('[aria-label="下载网络"]')!
      field.value='proxy';field.dispatchEvent(new Event('change',{bubbles:true}))
    })
    const fillProxy=async(value:string)=>act(async()=>{
      const field=container.querySelector<HTMLInputElement>('[aria-label="代理地址"]')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}))
    })
    await fillProxy('file:///secret')
    await act(async()=>button('保存网络与进度设置').click())
    expect(window.speaksub.trainer.saveNetworkSettings).not.toHaveBeenCalled()
    expect(container.textContent).toContain('有效的 HTTP')
    await fillProxy('socks5://127.0.0.1:1080')
    await act(async()=>container.querySelector<HTMLInputElement>('.vt-network input[type=checkbox]')!.click())
    await act(async()=>button('保存网络与进度设置').click())
    expect(window.speaksub.trainer.saveNetworkSettings).toHaveBeenCalledWith({mode:'proxy',proxyUrl:'socks5://127.0.0.1:1080',showProgress:false})
    expect(container.textContent).toContain('设置已保存')
  })
  it('shows unknown download totals honestly and switches to measured alignment progress', async () => {
    let finish!: (m:TrainerMaterial)=>void
    window.speaksub.trainer.importVideo=vi.fn(()=>new Promise<TrainerMaterial>(resolve=>{finish=resolve}))
    const taskId='4cb6a233-721d-4c12-b980-80fb884202b5'
    window.speaksub.trainer.taskProgress=vi.fn(async()=>({taskId,sequence:1,phase:1,stage:'downloading' as const,downloadedBytes:1024,elapsedSeconds:3}))
    await render(false)
    await act(async()=>container.querySelector('.vt-import form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})))
    expect(container.textContent).toContain('总大小未知')
    expect(container.querySelector('progress')?.hasAttribute('value')).toBe(false)
    expect(container.querySelector<HTMLSelectElement>('[aria-label="下载网络"]')?.matches(':disabled')).toBe(true)
    window.speaksub.trainer.taskProgress=vi.fn(async()=>({taskId,sequence:2,phase:2,stage:'aligning' as const,percent:25,completedWindows:2,totalWindows:8,elapsedSeconds:4}))
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,550))})
    expect(container.textContent).toContain('2 / 8 个音频窗口')
    expect(container.querySelector('progress')?.value).toBe(25)
    await act(async()=>{finish(material);await Promise.resolve()})
    expect(container.querySelector('progress')).toBeNull()
  })
  it('keeps cancellation available when progress display is disabled', async()=>{
    window.speaksub.trainer.networkSettings=vi.fn(async()=>({...defaultTrainerNetworkSettings,showProgress:false}))
    let reject!: (e:Error)=>void
    window.speaksub.trainer.importVideo=vi.fn(()=>new Promise<TrainerMaterial>((_,r)=>{reject=r}))
    window.speaksub.trainer.cancel=vi.fn(async()=>{reject(new Error('训练任务已取消。'))})
    await render(false)
    await act(async()=>container.querySelector('.vt-import form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})))
    expect(container.querySelector('progress')).toBeNull()
    await act(async()=>button('取消处理').click())
    expect(window.speaksub.trainer.cancel).toHaveBeenCalledOnce();expect(container.textContent).toContain('训练任务已取消')
    expect(container.querySelector<HTMLDetailsElement>('.vt-network')?.hidden).toBe(true)
  })
  it('uses an English system voice only for TTS failures, and cancels it on leaving', async () => {
    material.kind = 'text'; delete material.audio
    const speak = vi.fn(), cancel = vi.fn()
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [{ lang: 'en-US', name: 'System English' }], speak, cancel } })
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} })
    window.speaksub.trainer.tts = vi.fn(async () => { throw new Error('online unavailable') })
    await render(); await act(async () => button('播放标准发音').click())
    expect(speak).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('已使用系统英语语音')
    await act(async () => root.render(<div/>))
    expect(cancel).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
