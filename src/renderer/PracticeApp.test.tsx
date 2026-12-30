// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { App } from './PracticeApp'
import type { SpeakSubApi } from '../shared/types'
import { defaultPracticePreferences } from '../shared/practice-options'
import { defaultSubtitlePreferences } from '../shared/defaults'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let ready = true
let start: ReturnType<typeof vi.fn>
let save: ReturnType<typeof vi.fn>
const connection = () => ({ ready, pageVisible: false, activeProvider: 'chatgpt-web', providers: { 'chatgpt-web': ready } })
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  ready = true
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  start = vi.fn(async (preferences) => ({ session: { id: 's1', topic: preferences.activity, mode: preferences.mode }, voiceStarted: true, source: 'chatgpt-web', mode: preferences.mode }))
  save = vi.fn(async p => p)
  window.speaksub = {
    getState: async () => ({ connection: connection(), lifecycle: 'idle', settings: defaultSubtitlePreferences, events: [], microphone: { active: false, shortcut: 'F9', available: false } }),
    getPracticePreferences: async () => structuredClone(defaultPracticePreferences), getArchiveDirectory: async () => 'local-archive',
    savePracticePreferences: save, startPractice: start,
    showConnectionPage: vi.fn(async () => ({ ...connection(), pageVisible: true })),
    onConnectionState: () => () => {}, onSubtitleSettings: () => () => {}, onMicrophoneGateState: () => () => {}, onTranscript: () => () => {}, onAutomationStatus: () => () => {}, onPracticeEnded: () => () => {}
  } as unknown as SpeakSubApi
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers() })
const render = () => act(async () => { root.render(<App/>); await Promise.resolve() })
const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text))!
describe('simplified practice entry', () => {
  it('offers learning methods as a peer navigation entry, with its own readable library', async () => {
    window.speaksub.methodology = { list: vi.fn(async () => ({ articles: [], warnings: [] })) } as unknown as SpeakSubApi['methodology']
    await render()
    const nav = container.querySelector('[aria-label="主导航"]')!
    expect(nav.textContent).toContain('学习方法')
    await act(async () => button('学习方法').click())
    expect(window.speaksub.methodology.list).toHaveBeenCalledOnce()
    expect(container.querySelector('.ml-root')).not.toBeNull()
    expect(container.querySelector('.lc-root')).toBeNull()
  })
  it('separates prompt levels and independently saves both scenes and coaching templates', async () => {
    vi.useFakeTimers(); await render()
    await act(async () => button('设置').click()); await act(async () => button('提示词设置').click())
    expect(container.querySelector('#base-prompt')).not.toBeNull()
    expect(container.querySelector('#prompt-scene')).toBeNull()
    await act(async () => button('进阶').click())
    expect(container.querySelector('#base-prompt')).toBeNull()
    const changeText = async (selector: string, text: string) => act(async () => {
      const area = container.querySelector<HTMLTextAreaElement>(selector)!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const choose = async (selector: string, value: string) => act(async () => {
      const select = container.querySelector<HTMLSelectElement>(selector)!
      select.value = value; select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await changeText('#prompt-scene', '日常：先问我的早餐。')
    await choose('select', 'scene.debate')
    await changeText('#prompt-scene', '辩论：讨论养猫还是养狗。')
    const coachingSelect = '.sh-prompt-group:nth-of-type(2) select'
    await choose(coachingSelect, 'length.short')
    await changeText('#prompt-coaching', '只回复一句短句。')
    await choose(coachingSelect, 'lead.follow')
    await changeText('#prompt-coaching', '围绕我的经历追问。')
    await act(async () => vi.advanceTimersByTimeAsync(400))
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ activity: 'daily', promptOverrides: {
      'scene.daily': '日常：先问我的早餐。', 'scene.debate': '辩论：讨论养猫还是养狗。', 'length.short': '只回复一句短句。', 'lead.follow': '围绕我的经历追问。'
    } }))
    await act(async () => container.querySelector<HTMLButtonElement>('.sh-prompt-group:nth-of-type(2) .sh-secondary')!.click())
    await act(async () => vi.advanceTimersByTimeAsync(400))
    expect(save.mock.lastCall![0].promptOverrides['lead.follow']).toBeUndefined()
    expect(save.mock.lastCall![0].promptOverrides['scene.debate']).toContain('养猫')
    await act(async () => button('高级').click())
    expect(container.querySelector('#prompt-scene')).toBeNull()
    expect(container.querySelector('#prompt-review')).not.toBeNull()
    await act(async () => button('预览完整提示词').click())
    expect(container.querySelector<HTMLTextAreaElement>('[aria-label="完整提示词预览"]')!.value).toContain('日常：先问我的早餐。')
  })

  it('keeps prompt settings collapsed, saves edits and passes them to the next practice', async () => {
    vi.useFakeTimers(); await render()
    await act(async () => button('设置').click())
    expect(button('提示词设置').getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('#base-prompt')).toBeNull()
    await act(async () => button('提示词设置').click())
    const editor = container.querySelector<HTMLTextAreaElement>('#base-prompt')!
    expect(editor.value).toBe(defaultPracticePreferences.basePrompt)
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'Act as my patient travel coach.')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => vi.advanceTimersByTimeAsync(400))
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ basePrompt: 'Act as my patient travel coach.' }))
    await act(async () => button('放大编辑区').click())
    expect(button('缩小编辑区').getAttribute('aria-pressed')).toBe('true')
    await act(async () => button('高级').click())
    await act(async () => button('预览完整提示词').click())
    expect(container.querySelector<HTMLTextAreaElement>('[aria-label="完整提示词预览"]')!.value).toContain('Act as my patient travel coach.')
    await act(async () => button('提示词设置').click())
    expect(container.querySelector('#base-prompt')).toBeNull()
    await act(async () => button('AI 对话').click())
    await act(async () => button('随便聊聊').click())
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ basePrompt: 'Act as my patient travel coach.' }))
  })

  it('flushes prompt edits when leaving settings without waiting for the autosave timer', async () => {
    vi.useFakeTimers(); await render(); await act(async () => button('设置').click()); await act(async () => button('提示词设置').click())
    await act(async () => {
      const editor = container.querySelector<HTMLTextAreaElement>('#base-prompt')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, '刚刚修改的提示词')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(save).not.toHaveBeenCalled()
    await act(async () => button('AI 对话').click())
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ basePrompt: '刚刚修改的提示词' }))
  })

  it('loads a saved custom prompt and restores the default without changing coaching', async () => {
    vi.useFakeTimers()
    window.speaksub.getPracticePreferences = async () => ({ ...defaultPracticePreferences, basePrompt: 'My saved instructions', coaching: { ...defaultPracticePreferences.coaching, complexity: 'rich' } })
    await render(); await act(async () => button('设置').click()); await act(async () => button('提示词设置').click())
    expect(container.querySelector<HTMLTextAreaElement>('#base-prompt')!.value).toBe('My saved instructions')
    await act(async () => button('恢复默认提示词').click())
    await act(async () => vi.advanceTimersByTimeAsync(400))
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ basePrompt: defaultPracticePreferences.basePrompt, coaching: expect.objectContaining({ complexity: 'rich' }) }))
  })

  it('starts daily practice with one click and no configuration screen', async () => {
    await render()
    expect(container.querySelectorAll('.sh-coaching-fields select')).toHaveLength(0)
    expect(container.textContent).not.toMatch(/API|密钥|模型下载|难度设置/)
    await act(async () => button('随便聊聊').click())
    expect(start).toHaveBeenCalledExactlyOnceWith(defaultPracticePreferences)
    expect(container.textContent).toContain('结束并复盘')
  })
  it('starts the next practice immediately while the previous review runs in the background', async () => {
    window.speaksub.endPractice = vi.fn(async () => ({
      session: { id: 's1', topic: 'daily', mode: 'voice' },
      reviewPending: true
    })) as unknown as SpeakSubApi['endPractice']
    await render()
    await act(async () => button('随便聊聊').click())
    await act(async () => button('结束并复盘').click())
    expect(container.textContent).toContain('复盘正在后台生成，不影响开始下一场')
    start.mockClear()
    await act(async () => button('随便聊聊').click())
    expect(start).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="alert"]')?.textContent ?? '').not.toContain('请等待上一场复盘完成')
  })
  it('opens login instead of starting when disconnected', async () => {
    ready = false; await render()
    await act(async () => button('来场小辩论').click())
    expect(start).not.toHaveBeenCalled()
    expect(container.textContent).toContain('我已登录，回到练习')
  })
  it('disables an empty custom topic, then submits the material and coaching changes', async () => {
    await render()
    expect(button('围绕这些内容聊聊').disabled).toBe(true)
    await act(async () => button('希望 AI 怎样陪练').click())
    expect(container.querySelectorAll('.sh-coaching-fields select')).toHaveLength(5)
    await act(async () => {
      const area = container.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Discuss this article about travel.')
      area.dispatchEvent(new Event('input', { bubbles: true }))
      const select = container.querySelector('select')!
      select.value = 'rich'; select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => button('围绕这些内容聊聊').click())
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ activity: 'custom', content: 'Discuss this article about travel.', coaching: expect.objectContaining({ complexity: 'rich' }) }))
  })
  it('saves updated preferences for the next session', async () => {
    vi.useFakeTimers(); await render()
    await act(async () => button('希望 AI 怎样陪练').click())
    await act(async () => { const select = container.querySelectorAll('select')[3]; select.value = 'after-turn'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ coaching: expect.objectContaining({ correctionTiming: 'after-turn' }) }))
  })
  it('recovers the start buttons after a failed web startup', async () => {
    start.mockRejectedValueOnce(Error('ChatGPT connection lost'))
    await render(); await act(async () => button('随便聊聊').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('网络连接异常')
    expect(button('随便聊聊').disabled).toBe(false)
  })
})
