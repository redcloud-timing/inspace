/** Self-contained for execution in the provider page; never scan chat text. */
export function chatGPTPageState(root: ParentNode): { message: string; accountSwitch?: true; retryButton?: HTMLButtonElement } | undefined {
  const visible = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el)
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
  }
  const messageBody = '[data-markdown-text-style="assistant-message"], [data-user-message-bubble], [data-message-author-role="user"]'
  // Provider turn errors can lack role=alert and live inside an assistant turn.
  // Inspect only bounded Retry containers, never the conversation's full text.
  const accountSwitch = /你的帐[户号]已切换|您的帐[户号]已切换|你的账[户号]已切换|您的账[户号]已切换|your account (?:has (?:been )?|was )?(?:switched|changed)/i
  const accountRetries: HTMLButtonElement[] = []
  for (const button of root.querySelectorAll<HTMLButtonElement>('button')) {
    if (!visible(button) || button.closest(`aside, nav, ${messageBody}`)) continue
    if (!/^(重试|retry|try again)$/i.test((button.textContent ?? '').trim())) continue
    let container = button.parentElement
    for (let depth = 0; container && depth < 3; depth++, container = container.parentElement) {
      if (container.matches('body, main') || container.closest(messageBody)) break
      const text = container.innerText ?? container.textContent ?? ''
      if (text.length <= 600 && visible(container) && !container.querySelector(messageBody) && accountSwitch.test(text)) {
        accountRetries.push(button)
        break
      }
    }
  }
  const notices = [...root.querySelectorAll<HTMLElement>('h1, h2, [role="alert"], [role="alertdialog"]')]
    .filter(el => visible(el) && !el.closest('[data-message-author-role], [data-content-search-unit-key], article[data-testid^="conversation-turn-"], [data-markdown-text-style="assistant-message"], [data-user-message-bubble]'))
    .map(el => el.textContent ?? '').join('\n')
  if (/浏览器检查未能完成|browser check.{0,30}(failed|could not|couldn.t)|verify you are human|验证您是人类/i.test(notices)) return { message: 'ChatGPT 浏览器检查未完成。请打开网页，刷新并完成页面检查后重试。' }
  if (/无法加载你的账户|无法加载您的账户|unable to load your account|couldn.t load your account/i.test(notices)) return { message: 'ChatGPT 当前无法加载账户。请打开网页，恢复登录和网络连接后重试。' }
  if (accountRetries.length || accountSwitch.test(notices)) {
    const retryButton = accountRetries.length === 1 ? accountRetries[0] : undefined
    return {
      message: 'ChatGPT 提示账户已切换，本条请求未完成。请在当前网页确认账户后点击“重试”；若再次出现，请结束练习后刷新连接页。',
      accountSwitch: true,
      retryButton: retryButton && !retryButton.matches(':disabled, [aria-disabled="true"]') && !retryButton.closest('[inert]') ? retryButton : undefined
    }
  }
  if (/network error|connection (?:failed|lost)|unable to connect|could(?:n.t| not) connect|网络错误|网络连接.{0,8}(?:断开|失败)|无法连接|连接失败/i.test(notices)) return { message: 'ChatGPT 网络或语音连接失败。请打开连接页检查网络和网页提示后重试。' }
  if (/something went wrong|出错了|出了点问题|too many requests|you.ve reached|达到.{0,12}(上限|限制)/i.test(notices)) return { message: 'ChatGPT 网页提示请求错误或使用限制，请打开网页处理后重试。' }
  return undefined
}
