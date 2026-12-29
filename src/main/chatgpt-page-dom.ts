/** Self-contained so the exact same parser can run inside Electron's web page. */
export function readChatGPTMessages(root: ParentNode): Array<{ sourceMessageId: string; speaker: string; text: string }> {
  const selector = '[data-message-author-role="user"], [data-message-author-role="assistant"], [data-content-search-unit-key$=":user"], [data-content-search-unit-key$=":assistant"], article[data-testid^="conversation-turn-"][data-turn="user"], article[data-testid^="conversation-turn-"][data-turn="assistant"]'
  // A conversation/search wrapper can contain many messages. Keep the actual
  // content owner rather than an outer wrapper or empty nested attribution.
  const bodySelector = '[data-markdown-text-style="assistant-message"], [data-user-message-bubble]'
  const nodes = [...root.querySelectorAll<HTMLElement>(`${selector}, ${bodySelector}`)]
    .filter(node => node.matches(selector) || (!node.closest(selector) && !node.closest('aside, nav')))
  const host = root as ParentNode & { __speaksubMessageIds?: WeakMap<Element, string> }
  const fallbackIds = host.__speaksubMessageIds ??= new WeakMap<Element, string>()
  return nodes.flatMap((node) => {
    const unit = node.closest<HTMLElement>('[data-content-search-unit-key$=":user"], [data-content-search-unit-key$=":assistant"]')
    const turn = node.closest<HTMLElement>('article[data-testid^="conversation-turn-"]')
    const unitKey = unit?.getAttribute('data-content-search-unit-key') ?? ''
    const speaker = node.getAttribute('data-message-author-role') || node.getAttribute('data-turn') || unitKey.match(/:(user|assistant)$/)?.[1]
      || (node.matches('[data-markdown-text-style="assistant-message"]') ? 'assistant' : node.matches('[data-user-message-bubble]') ? 'user' : undefined)
    if (speaker !== 'user' && speaker !== 'assistant') return []
    const content = node.querySelector<HTMLElement>(speaker === 'user'
      ? '[data-user-message-bubble] [data-search-result-target], [data-user-message-bubble]'
      : '[data-markdown-text-style="assistant-message"]') ?? node
    // Follow the real message body to its nearest attributed owner. Empty
    // nested attribution markers must not suppress an outer final answer.
    if (content !== node && content.closest(selector) !== node) return []
    if (content === node && [...node.querySelectorAll(selector)].some(child => (child.textContent ?? '').trim())) return []
    const copy = content.cloneNode(true) as HTMLElement
    copy.querySelectorAll('button, [role="button"], [data-conversation-role], [aria-hidden="true"]').forEach(element => element.remove())
    // textContent includes the complete collapsed user prompt, without clipping
    // it to the visible “show more” preview. Preserve paragraph boundaries.
    copy.querySelectorAll('p, li, pre, br').forEach(element => element.append('\n'))
    const text = (copy.textContent ?? '').trim()
    const selected = node.closest('[data-chatgpt-selection-message-id]') ?? node.querySelector('[data-chatgpt-selection-message-id]')
    let sourceMessageId = node.getAttribute('data-message-id') || turn?.getAttribute('data-message-id')
      || selected?.getAttribute('data-chatgpt-selection-message-id')
      || (node.getAttribute('data-chatgpt-search-message-ids') || unit?.getAttribute('data-chatgpt-search-message-ids'))?.trim().split(/\s+/)[0]
      || node.id || unitKey || (turn && `${turn.id || turn.getAttribute('data-testid')}:${speaker}`)
    if (!sourceMessageId) {
      sourceMessageId = fallbackIds.get(node) ?? `dom-${crypto.randomUUID()}`
      fallbackIds.set(node, sourceMessageId)
    }
    return text ? [{ sourceMessageId, speaker, text }] : []
  })
}
