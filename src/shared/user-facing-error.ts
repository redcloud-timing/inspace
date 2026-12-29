/** Keep system/SDK errors understandable without exposing English stack traces. */
export function userFacingError(error: unknown, fallback = '操作未完成，请稍后重试。'): string {
  const message = (error instanceof Error ? error.message : typeof error === 'string' ? error : '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim()
  if (/[\u3400-\u9fff]/.test(message)) return message
  if (/network|fetch|connection|timeout|timed out|ERR_(?:INTERNET|CONNECTION|NAME)/i.test(message)) return '网络连接异常，请检查连接后重试。'
  if (/permission|notallowed|access denied/i.test(message)) return '权限不足，请检查麦克风或文件访问权限。'
  if (/too_big|invalid_type|invalid_value|ZodError/i.test(message)) return '设置内容不符合要求，请检查输入长度和选项。'
  return fallback
}
