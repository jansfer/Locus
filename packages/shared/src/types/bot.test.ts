import { describe, expect, test } from 'bun:test'
import { validateBotName, validateBotPurpose } from './bot'

describe('Bot 名称与职责校验', () => {
  test('Given 正常名称两端带空格 When 校验名称 Then 返回 trim 后的名称', () => {
    expect(validateBotName('  代码审查助手  ', [])).toBe('代码审查助手')
  })

  test('Given 空名称或纯空白 When 校验名称 Then 拒绝', () => {
    expect(() => validateBotName('', [])).toThrow('bot_name_invalid')
    expect(() => validateBotName('   ', [])).toThrow('bot_name_invalid')
  })

  test('Given 含换行控制字符或超长名称 When 校验名称 Then 拒绝', () => {
    expect(() => validateBotName('第一行\n第二行', [])).toThrow('bot_name_invalid')
    expect(() => validateBotName('a'.repeat(65), [])).toThrow('bot_name_invalid')
    expect(validateBotName('a'.repeat(64), [])).toHaveLength(64)
  })

  test('Given 已有同名（大小写不同）的 Bot When 新建重名 Then 拒绝；重命名自己排除自己', () => {
    const existing = [{ id: '1', name: 'Scout' }]
    expect(() => validateBotName('scout', existing)).toThrow('bot_name_taken')
    expect(validateBotName('SCOUT', existing, '1')).toBe('SCOUT')
  })

  test('Given 职责超长 When 校验职责 Then 拒绝，空职责归一化为空字符串', () => {
    expect(validateBotPurpose(undefined)).toBe('')
    expect(validateBotPurpose('  帮我看 PR  ')).toBe('帮我看 PR')
    expect(() => validateBotPurpose('a'.repeat(501))).toThrow('bot_purpose_too_long')
  })
})
