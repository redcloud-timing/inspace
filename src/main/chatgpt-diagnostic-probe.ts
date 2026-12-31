/** Read-only snapshot used by developer diagnostics. Never sends prompts or reads credentials. */
export interface ChatGPTMessageShape { sourceMessageId: string; speaker: string; text: string }
export interface ChatGPTDiagnosticSnapshot {
  schemaVersion: 1
  messages: ChatGPTMessageShape[]
  controls: { composer: boolean; send: boolean; stop: boolean; voice: boolean; endVoice: boolean }
  warnings: string[]
}

const visible = (element: Element): boolean => !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true'
const countVisible = (root: ParentNode, selector: string): boolean => [...root.querySelectorAll(selector)].some(visible)

/** Pure DOM probe; the caller supplies the same message reader used by the running app. */
export function diagnoseChatGPTDocument(root: ParentNode, readMessages: (root: ParentNode) => ChatGPTMessageShape[]): ChatGPTDiagnosticSnapshot {
  const messages = readMessages(root)
  const controls = {
    composer: countVisible(root, '#prompt-textarea, textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]'),
    send: countVisible(root, 'button[data-testid*="send" i], button[aria-label*="send" i], button[aria-label*="发送"], button[title*="Send" i], button[title*="发送"]'),
    stop: countVisible(root, 'button[data-testid*="stop" i], button[aria-label*="stop" i], button[aria-label*="停止"]'),
    voice: countVisible(root, 'button[aria-label*="voice" i], button[aria-label*="语音"], button[data-testid*="voice" i], button[aria-label*="dictation" i]'),
    endVoice: countVisible(root, 'button[aria-label*="end voice" i], button[aria-label*="结束语音"], button[aria-label*="stop voice" i]'),
  }
  const text = (root as ParentNode & { body?: { textContent: string | null } }).body?.textContent ?? root.textContent ?? ''
  const warnings: string[] = []
  if (!messages.length) warnings.push('no-readable-messages')
  if (!controls.composer) warnings.push('no-composer')
  if (/verify (?:that )?you are human|checking your browser|确认您是人类|验证您是人类|account (?:deactivated|suspended)|账户已被停用/i.test(text)) warnings.push('account-or-browser-check')
  if (/network error|something went wrong|网络错误|出错了/i.test(text)) warnings.push('provider-error')
  return { schemaVersion: 1, messages, controls, warnings }
}
