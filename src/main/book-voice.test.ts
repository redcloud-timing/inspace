import { describe, expect, it, vi } from 'vitest'
import { BookVoice } from './book-voice'
import { splitParagraph } from './book-text'

const paragraphs = ['First one. Still first.', 'Second.', 'Third.', 'Fourth.', 'Fifth.', 'Sixth.', 'Seventh.', 'Eighth.']
function location(i: number, chapter = 0, lines = paragraphs) {
  const data = { paragraphs: lines, sentences: lines.flatMap((p, n) => splitParagraph(p, n)) }
  const { paragraph, offset } = data.sentences[i]
  return { data, i, at: { id: 'a'.repeat(64), chapter, paragraph, offset } }
}
function setup() {
  const controls = {
    available: vi.fn(() => true), pause: vi.fn(async () => {}), ready: vi.fn(async () => {}),
    unmute: vi.fn(async () => {}), send: vi.fn(async (_prompt: string) => {})
  }
  return { ...controls, voice: new BookVoice(location(0).at.id, controls) }
}

describe('book voice', () => {
  it('publishes a new revision whenever a pending opening is cancelled', async () => {
    const { voice, pause } = setup()
    const before = voice.revision
    await voice.pause()
    expect(voice.revision).toBe(before + 1)
    expect(pause).toHaveBeenCalledOnce()
  })

  it('sends the local paragraph window once, then only missing sentences and the latest focus across jumps', async () => {
    const { voice, send, pause, unmute } = setup()
    await voice.resume(location(2))
    expect(pause).toHaveBeenCalledBefore(send)
    expect(send).toHaveBeenCalledBefore(unmute)
    const prompt = send.mock.calls[0][0]
    expect(prompt).toContain('"当前句":"1-3"')
    expect(prompt).toContain('First one.')
    expect(prompt).toContain('Still first.')
    expect(prompt).toContain('Third.')
    expect(prompt).not.toContain('Fourth.')
    await voice.pause()
    await voice.resume(location(2))
    expect(send).toHaveBeenCalledOnce()
    await voice.resume(location(3))
    expect(send.mock.calls[1][0]).toContain('1-4')
    expect(send.mock.calls[1][0]).not.toContain('原文')
    await voice.resume(location(4))
    expect(send.mock.calls[2][0]).toContain('Fifth.')
    expect(send.mock.calls[2][0]).not.toContain('Third.')
    await voice.resume(location(8))
    expect(send.mock.calls[3][0]).toContain('Seventh.')
    expect(send.mock.calls[3][0]).not.toContain('Sixth.')
    await voice.resume(location(2, 1))
    expect(send.mock.calls[4][0]).toContain('2-3')
    expect(send.mock.calls[4][0]).toContain('Second.')
  })
  it('limits large paragraphs while retaining the whole focus and avoids cross-book disclosure', async () => {
    const { voice, send } = setup()
    const line = 'long '.repeat(320) + 'end.'
    await voice.resume(location(1, 0, ['Before.', line, 'After.']))
    expect(send.mock.calls[0][0]).toContain(line)
    expect(send.mock.calls[0][0]).not.toMatch(/Before|After/)
    const other = location(0)
    other.at.id = 'b'.repeat(64)
    await expect(voice.resume(other)).rejects.toThrow(/另一册/)
    await expect(voice.resume(location(0, 0, ['x'.repeat(6001)]))).rejects.toThrow(/分句/)
    expect(send).toHaveBeenCalledOnce()
  })
  it('retries failed sends but does not resend acknowledged text on microphone failure', async () => {
    const { voice, send, unmute, pause } = setup()
    send.mockRejectedValueOnce(new Error('draft'))
    await expect(voice.resume(location(2))).rejects.toThrow('draft')
    expect(unmute).not.toHaveBeenCalled()
    unmute.mockRejectedValueOnce(new Error('mic'))
    await expect(voice.resume(location(2))).rejects.toThrow('mic')
    expect(pause).toHaveBeenCalledTimes(4)
    await voice.resume(location(2))
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1])
  })
  it('cancels pending activation on mute and refuses concurrent opens', async () => {
    const { voice, send, unmute } = setup()
    let finish!: () => void
    send.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const opening = voice.resume(location(0))
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    await expect(voice.resume(location(1))).rejects.toThrow(/同步/)
    await voice.pause()
    finish()
    await expect(opening).rejects.toThrow(/取消/)
    expect(unmute).not.toHaveBeenCalled()
    await voice.resume(location(0))
    expect(send).toHaveBeenCalledOnce()
  })
})
