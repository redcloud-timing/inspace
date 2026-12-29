export type TrainerStartupReason = 'memory' | 'dependency' | 'native-library' | 'permission' | 'unexpected-exit'

/** Classify locally; never return raw Python output, URLs, paths or credentials. */
export function trainerStartupFailure(stderr: string, code: number | null, signal: string | null) {
  const status = code === null ? undefined : code >>> 0
  let reason: TrainerStartupReason = 'unexpected-exit'
  let guidance = '请重试；若仍失败，请提供训练服务诊断记录。'
  if (/PermissionError|WinError\s*5\b|\[Errno 13\]|Access is denied|拒绝访问/i.test(stderr)) {
    reason = 'permission'
    guidance = '训练数据目录没有写入权限，请用 start-dev.cmd 重新启动开发版；若仍失败，请检查数据目录权限。'
  } else if (/MemoryError|WinError\s*1455|paging file|页面文件太小|not enough (?:memory|storage)/i.test(stderr) || status === 0xc0000017 || status === 0xc000012d) {
    reason = 'memory'
    guidance = '系统可用内存或虚拟内存不足，请关闭占用较大的程序后重试。'
  } else if (/ModuleNotFoundError|No module named|ImportError: cannot import name/i.test(stderr)) {
    reason = 'dependency'
    guidance = '训练依赖缺失或版本不匹配，请运行项目 scripts/setup-trainer.ps1 后重试。'
  } else if (/DLL load failed|WinError\s*(?:126|127|193|1114)\b/i.test(stderr) || status === 0xc0000135 || status === 0xc0000142) {
    reason = 'native-library'
    guidance = '训练依赖的本机组件加载失败，请运行项目 scripts/setup-trainer.ps1 检查环境后重试。'
  }
  const detail = status !== undefined ? `退出码 0x${status.toString(16).padStart(8, '0')}` : signal ? '进程被终止' : '退出码未知'
  return { reason, retryable: reason === 'unexpected-exit', message: `训练服务启动失败（${detail}）。${guidance}` }
}

export class TrainerStartupExitError extends Error {
  readonly retryable: boolean
  constructor(failure: ReturnType<typeof trainerStartupFailure>) {
    super(failure.message)
    this.retryable = failure.retryable
  }
}
