import { isStableChatGPTConversationUrl } from './chatgpt-marker'

export interface BookConversationCapture {
  ok: boolean
  conversationUrl?: string
}

/**
 * Keeps one book-voice session tied to the ChatGPT conversation it started.
 *
 * ChatGPT may replace its route a moment after the first message is sent. A
 * provisional URL is ignored; once a stable /c/<id> URL is observed it is
 * fixed and never follows later navigation. Capture work is shared so the
 * startup capture and a later 开麦 request cannot start competing polls.
 */
export class BookConversationBinding {
  private fixed?: string
  private pending?: Promise<string | undefined>

  constructor(
    private readonly capture: () => Promise<BookConversationCapture>,
    private readonly currentUrl: () => string,
  ) {}

  get url(): string | undefined { return this.fixed }

  private stableUrl(url: string | undefined): string | undefined {
    if (!url) return undefined
    const base = url.split(/[?#]/)[0]
    return isStableChatGPTConversationUrl(base) ? base : undefined
  }

  /** Bind the current stable URL, if there is one, without starting a poll. */
  sync(): string | undefined {
    if (!this.fixed) this.fixed = this.stableUrl(this.currentUrl())
    return this.fixed
  }

  /**
   * Return the bound URL, or wait for one shared capture to confirm it.
   * Failed or timed-out captures clear the shared work so a later 开麦 retry
   * can ask ChatGPT again.
   */
  wait(): Promise<string | undefined> {
    const current = this.sync()
    if (current) return Promise.resolve(current)
    if (!this.pending) {
      let run: Promise<string | undefined>
      run = this.capture()
        .then(result => {
          if (result.ok) this.fixed ??= this.stableUrl(result.conversationUrl)
          return this.fixed
        })
        .catch(() => this.fixed)
        .finally(() => { if (this.pending === run) this.pending = undefined })
      this.pending = run
    }
    return this.pending
  }
}
