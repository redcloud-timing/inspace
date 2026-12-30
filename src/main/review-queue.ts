// Serializes review jobs while keeping one pending promise per session.
export class ReviewQueue {
  private tail: Promise<void> = Promise.resolve()
  private pending = new Map<string, Promise<unknown>>()

  get busy(): boolean {
    return this.pending.size > 0
  }

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key)
    if (existing) return existing as Promise<T>
    const started = this.tail.then(task)
    this.tail = started.then(() => undefined, () => undefined)
    const tracked = started.finally(() => {
      if (this.pending.get(key) === tracked) this.pending.delete(key)
    })
    this.pending.set(key, tracked)
    return tracked
  }
}
