import { describe, expect, it, vi } from 'vitest'
import { BookConversationBinding } from './book-conversation'

const stable = 'https://chatgpt.com/c/11111111-1111-4111-8111-111111111111'
const stableWithQuery = stable + '?model=gpt-5#bottom'
const provisional = 'https://chatgpt.com/c/web:request-id'

describe('book conversation binding', () => {
  it('binds the current stable URL and ignores query and fragment changes', async () => {
    const capture = vi.fn(async () => ({ ok: false }))
    const binding = new BookConversationBinding(capture, () => stableWithQuery)
    expect(binding.sync()).toBe(stable)
    expect(binding.url).toBe(stable)
    expect(capture).not.toHaveBeenCalled()
    await expect(binding.wait()).resolves.toBe(stable)
  })

  it('does not bind provisional ChatGPT routes', async () => {
    const capture = vi.fn(async () => ({ ok: false }))
    const binding = new BookConversationBinding(capture, () => provisional)
    expect(binding.sync()).toBeUndefined()
    await expect(binding.wait()).resolves.toBeUndefined()
    expect(capture).toHaveBeenCalledOnce()
  })

  it('waits for a delayed stable URL and strips its query', async () => {
    const capture = vi.fn(async () => ({ ok: true, conversationUrl: stableWithQuery }))
    const binding = new BookConversationBinding(capture, () => provisional)
    await expect(binding.wait()).resolves.toBe(stable)
    expect(binding.url).toBe(stable)
  })

  it('shares one capture between startup and repeated talk requests', async () => {
    let finish!: (value: { ok: boolean; conversationUrl?: string }) => void
    const capture = vi.fn(() => new Promise<{ ok: boolean; conversationUrl?: string }>(resolve => { finish = resolve }))
    const binding = new BookConversationBinding(capture, () => 'https://chatgpt.com/')
    const first = binding.wait()
    const second = binding.wait()
    expect(capture).toHaveBeenCalledOnce()
    finish({ ok: true, conversationUrl: stable })
    await expect(first).resolves.toBe(stable)
    await expect(second).resolves.toBe(stable)
    expect(capture).toHaveBeenCalledOnce()
  })

  it('lets a later talk retry capture after a failure or timeout', async () => {
    const capture = vi.fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, conversationUrl: stable })
    const binding = new BookConversationBinding(capture, () => '')
    await expect(binding.wait()).resolves.toBeUndefined()
    await expect(binding.wait()).resolves.toBe(stable)
    expect(capture).toHaveBeenCalledTimes(2)
  })

  it('keeps the first stable conversation if a capture finishes after the route was bound', async () => {
    const other = 'https://chatgpt.com/c/22222222-2222-4222-8222-222222222222'
    let finish!: (value: { ok: boolean; conversationUrl?: string }) => void
    const capture = vi.fn(() => new Promise<{ ok: boolean; conversationUrl?: string }>(resolve => { finish = resolve }))
    let current = provisional
    const binding = new BookConversationBinding(capture, () => current)
    const waiting = binding.wait()
    current = stable
    expect(binding.sync()).toBe(stable)
    finish({ ok: true, conversationUrl: other })
    await expect(waiting).resolves.toBe(stable)
    expect(binding.url).toBe(stable)
  })
})
