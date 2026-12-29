import type { WebContents } from 'electron'
import { normalizeSpeaker } from '../shared/transcript'
import type { TranscriptEvent } from '../shared/types'
import { readChatGPTMessages } from './chatgpt-page-dom'

type PageMessage = { sourceMessageId: string; speaker: string; text: string; status: 'streaming' | 'complete' }

/** Web practice adapters share this small lifecycle. */
export interface SourceAdapter {
  start(): void
  stop(): void
  flush?(): Promise<void>
}

/** Testable selector contract for the current ChatGPT conversation DOM. */
export function parseChatGPTPage(root: ParentNode): PageMessage[] {
  return readChatGPTMessages(root).map(row => ({ ...row, status: 'complete' }))
}

const observerScript = `(() => {
  if (window.__speaksubDrain) return;
  const readMessages = ${readChatGPTMessages.toString()};
  const queue = new Map(); const seen = new Map();
  const read = (emit = true) => {
    const busy = [...document.querySelectorAll('button[data-testid="stop-button"], button[aria-label="Stop generating" i], button[aria-label="Stop" i], button[aria-label="停止生成"], button[aria-label="停止"]')].some(button => button.getClientRects().length > 0);
    readMessages(document).forEach(({sourceMessageId, speaker, text}) => {
      const status = speaker === 'assistant' && busy ? 'streaming' : 'complete'; const signature = status + '\\0' + text;
      if (seen.get(sourceMessageId) === signature) return;
      seen.set(sourceMessageId, signature);
      if (emit) queue.set(sourceMessageId, { sourceMessageId, speaker, text, status });
    });
  };
  const observer = new MutationObserver(() => read(true)); observer.observe(document.body, { childList: true, subtree: true, characterData: true }); read(true);
  // Final generation state can change via attributes alone. Re-read before
  // draining so the last streaming chunk always receives a complete update.
  window.__speaksubDrain = (replay = false) => { if (replay) seen.clear(); read(true); const rows = [...queue.values()]; queue.clear(); return rows; };
  window.__speaksubStop = () => { observer.disconnect(); delete window.__speaksubDrain; delete window.__speaksubStop; };
})()`

export class ChatGPTAdapter implements SourceAdapter {
  private timer?: NodeJS.Timeout
  private generation = 0
  private draining = false
  private failures = 0
  private lastReceivedAt = 0
  private replay = false

  constructor(private readonly contents: WebContents, private readonly onEvent: (event: Omit<TranscriptEvent, 'id' | 'sessionId'>) => void, private readonly onUnsupported: () => void) {}

  start(): void {
    if (this.timer) return
    this.generation += 1
    this.failures = 0
    this.replay = true
    void this.drain()
    this.timer = setInterval(() => void this.drain(), 350)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.generation += 1
    void this.contents.executeJavaScript('window.__speaksubStop?.()').catch(() => undefined)
  }

  async flush(): Promise<void> {
    const deadline = Date.now() + 6000
    while (this.draining && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
    if (Date.now() >= deadline) return
    this.lastReceivedAt = Date.now()
    do {
      await this.drain(Math.min(4000, deadline - Date.now()))
      if (Date.now() - this.lastReceivedAt >= 750) break
      await new Promise(resolve => setTimeout(resolve, 250))
    } while (Date.now() < deadline)
  }

  private async drain(timeoutMs = 4000): Promise<void> {
    if (this.draining || this.contents.isDestroyed()) return
    const generation = this.generation
    this.draining = true
    let timeout: NodeJS.Timeout | undefined
    try {
      // Navigation can remove the page observer, or transiently reject execution.
      // Ensure and drain in one page call; every later poll can recover it.
      const execution = this.contents.executeJavaScript(`(() => {
        if (!document.body) return null;
        ${observerScript};
        return window.__speaksubDrain?.(${this.replay}) ?? null;
      })()`)
      const rows = await Promise.race([
        execution,
        new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('Subtitle read timed out')), timeoutMs) })
      ]) as PageMessage[] | null
      if (generation !== this.generation) return
      if (!rows) { this.markUnsupported(); return }
      this.replay = false
      if (rows.length) this.lastReceivedAt = Date.now()
      this.failures = 0
      for (const row of rows) {
        const speaker = normalizeSpeaker(row.speaker)
        if (!speaker) continue
        this.onEvent({ sourceMessageId: row.sourceMessageId, speaker, text: row.text, status: row.status, receivedAt: new Date().toISOString() })
      }
    } catch { if (generation === this.generation) { this.replay = true; this.markUnsupported() } }
    finally { clearTimeout(timeout); this.draining = false }
  }

  private markUnsupported(): void {
    this.failures += 1
    // Allow a short document transition before showing an error, but keep
    // polling after the warning so recovery never requires ending practice.
    if (this.failures === 5) this.onUnsupported()
  }
}
