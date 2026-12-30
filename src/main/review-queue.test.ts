import { describe, expect, it, vi } from 'vitest'
import { ReviewQueue } from './review-queue'

describe('background review queue', () => {
  it('runs different sessions serially and stays busy until the queue drains', async () => {
    const queue = new ReviewQueue()
    let releaseFirst!: () => void
    const gate = new Promise<void>(resolve => { releaseFirst = resolve })
    const first = queue.run('session-a', async () => { await gate; return 'a' })
    const secondTask = vi.fn(async () => 'b')
    const second = queue.run('session-b', secondTask)
    expect(queue.busy).toBe(true)
    await Promise.resolve()
    expect(secondTask).not.toHaveBeenCalled()
    releaseFirst()
    await expect(first).resolves.toBe('a')
    await expect(second).resolves.toBe('b')
    expect(secondTask).toHaveBeenCalledOnce()
    expect(queue.busy).toBe(false)
  })

  it('keeps processing after a failure and deduplicates the same session', async () => {
    const queue = new ReviewQueue()
    const review = vi.fn(async () => { throw new Error('failed review') })
    const first = queue.run('session-a', review)
    const duplicate = queue.run('session-a', review)
    expect(duplicate).toBe(first)
    const next = queue.run('session-b', async () => 'next')
    await expect(first).rejects.toThrow('failed review')
    await expect(next).resolves.toBe('next')
    expect(review).toHaveBeenCalledOnce()
    expect(queue.busy).toBe(false)
  })
})
