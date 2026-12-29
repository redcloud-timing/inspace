import { describe, expect, it } from 'vitest'
import { userFacingError } from './user-facing-error'
describe('Chinese user-facing errors', () => {
  it('preserves Chinese guidance and removes Electron transport prefixes', () => {
    expect(userFacingError(new Error("Error invoking remote method 'practice:start': Error: 请先登录 ChatGPT。"))).toBe('请先登录 ChatGPT。')
    expect(userFacingError(new Error('connection lost'))).toBe('网络连接异常，请检查连接后重试。')
    expect(userFacingError(new Error('Permission denied'))).toContain('权限不足')
    expect(userFacingError(new Error('Unexpected failure'), '加载失败，请重试。')).toBe('加载失败，请重试。')
  })
})
