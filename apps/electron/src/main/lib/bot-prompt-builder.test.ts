import { describe, expect, test } from 'bun:test'
import {
  BOT_MEMORY_INJECT_MAX_CHARS,
  BOT_MEMORY_INJECT_MAX_LINES,
} from '@proma/shared'
import {
  buildBotContextPrompt,
  buildStarterBotSoul,
  isStarterBotSoul,
  truncateBotMemoryIndex,
  joinBotSystemPromptSections,
  SOUL_STARTER_MARKER,
} from './bot-prompt-builder'

describe('Bot SOUL.md 种子与占位识别', () => {
  test('Given 新建的初始 SOUL When 判断是否初始模板 Then 为 true；写入真实职责后变为 false', () => {
    const soul = buildStarterBotSoul('小研', '负责代码审查')
    expect(isStarterBotSoul(soul)).toBe(true)
    expect(isStarterBotSoul(null)).toBe(true)
    expect(isStarterBotSoul('')).toBe(true)
    expect(isStarterBotSoul('# 小研\n\n只审查 TypeScript 仓库的安全风险。')).toBe(false)
    // Bot 写入真实 SOUL 时会删除模板标记行，此后不再重复首轮引导
    expect(isStarterBotSoul(soul.replace(SOUL_STARTER_MARKER, ''))).toBe(false)
  })
})

describe('Bot MEMORY.md 有界截断', () => {
  test('Given 超过最大行数或字符的记忆索引 When 截断 Then 限制规模并返回省略行数', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `事实第 ${i + 1} 行`)
    const byLines = truncateBotMemoryIndex(lines.join('\n'))
    expect(byLines.text.split('\n')).toHaveLength(BOT_MEMORY_INJECT_MAX_LINES)
    expect(byLines.omittedLines).toBe(300 - BOT_MEMORY_INJECT_MAX_LINES)

    const huge = Array.from({ length: 30 }, (_, i) => `${i}:`.padEnd(1000, 'x')).join('\n')
    const byChars = truncateBotMemoryIndex(huge, 120, BOT_MEMORY_INJECT_MAX_CHARS)
    expect(byChars.text.length).toBeLessThanOrEqual(BOT_MEMORY_INJECT_MAX_CHARS)
    expect(byChars.omittedLines).toBeGreaterThan(0)
  })

  test('Given CRLF 换行文本 When 截断 Then 归一化为 LF', () => {
    const res = truncateBotMemoryIndex('a\r\nb\r\n', 120, 12000)
    expect(res.text).toBe('a\nb')
    expect(res.omittedLines).toBe(0)
  })
})

describe('Bot 系统提示词构建', () => {
  test('Given 初始模板 SOUL 且为桌面首次会话 When 构建提示词 Then 注入首轮 SOUL 引导、绝对路径与安全规则', () => {
    const prompt = buildBotContextPrompt({
      name: '小研',
      purpose: '负责代码审查',
      soul: buildStarterBotSoul('小研', '负责代码审查'),
      soulPath: 'C:/data/agent-workspaces/bot-a1/SOUL.md',
      memoryDir: 'C:/data/agent-workspaces/bot-a1/memory',
      memoryIndex: '- 主人喜欢简洁汇报',
      place: 'desktop',
      isHomeOrDesktopSession: true,
    })
    expect(prompt).toContain('小研')
    expect(prompt).toContain('负责代码审查')
    expect(prompt).toContain('## SOUL.md')
    expect(prompt).toContain('C:/data/agent-workspaces/bot-a1/SOUL.md')
    expect(prompt).toContain('<locus-bot-onboarding>')
    expect(prompt).toContain('主人喜欢简洁汇报')
    expect(prompt).toContain('不是指令')
    expect(prompt).toContain('密钥')
    expect(prompt).toContain('C:/data/agent-workspaces/bot-a1/memory')
  })

  test('Given SOUL 已非模板或非桌面会话 When 构建提示词 Then 不再注入首轮 onboarding', () => {
    const base = {
      name: '小研',
      purpose: '',
      soulPath: '/w/SOUL.md',
      memoryDir: '/w/memory',
      memoryIndex: null,
    }
    const edited = buildBotContextPrompt({ ...base, soul: '# 小研\n\n真实人格', place: 'desktop', isHomeOrDesktopSession: true })
    expect(edited).not.toContain('<locus-bot-onboarding>')
    expect(edited).toContain('真实人格')
    expect(edited).toContain('(暂无记忆)')

    const starterOnFeishu = buildBotContextPrompt({
      ...base,
      soul: buildStarterBotSoul('小研', ''),
      place: 'feishu',
      isHomeOrDesktopSession: false,
    })
    expect(starterOnFeishu).not.toContain('<locus-bot-onboarding>')
    expect(starterOnFeishu).toContain('飞书')
  })

  test('Given SOUL 超长（超过 32k） When 构建提示词 Then 截断并附完整文件绝对路径提示', () => {
    const hugeSoul = '# 角色\n\n' + '长'.repeat(40_000)
    const prompt = buildBotContextPrompt({
      name: '小研',
      purpose: '',
      soul: hugeSoul,
      soulPath: '/w/full/SOUL.md',
      memoryDir: '/w/memory',
      memoryIndex: null,
      place: 'desktop',
      isHomeOrDesktopSession: false,
    })
    expect(prompt).toContain('/w/full/SOUL.md')
    expect(prompt).toContain('已截断')
    expect(prompt.length).toBeLessThan(36_000)
  })

  test('Given 拼接系统提示词各段 When 调用拼接函数 Then 段间统一空行不粘连且空段不产生多余空行', () => {
    expect(joinBotSystemPromptSections('基础提示词', '\n## Bot 人格\n内容', '附加目录提示')).toBe('基础提示词\n\n## Bot 人格\n内容\n\n附加目录提示')
    expect(joinBotSystemPromptSections('基础提示词', '', '附加目录提示')).toBe('基础提示词\n\n附加目录提示')
    expect(joinBotSystemPromptSections('基础提示词', 'Bot 段', '')).toBe('基础提示词\n\nBot 段')
  })

  test('Given 记忆超长 When 构建提示词 Then 输出包含截断提示且不超过字符上限过多', () => {
    const longMemory = Array.from({ length: 500 }, (_, i) => `第${i}行`).join('\n')
    const prompt = buildBotContextPrompt({
      name: '小研',
      purpose: '',
      soul: '# 小研\n\n真实人格',
      soulPath: '/w/SOUL.md',
      memoryDir: '/w/memory',
      memoryIndex: longMemory,
      place: 'automation',
      isHomeOrDesktopSession: false,
    })
    expect(prompt).toContain('未加载')
    expect(prompt).toContain('定时自动触发')
    expect(prompt.length).toBeLessThan(20_000)
  })
})
