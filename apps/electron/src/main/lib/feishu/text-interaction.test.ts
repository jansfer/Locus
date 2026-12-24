import { describe, expect, test } from 'bun:test'
import type { AskUserQuestion } from '@proma/shared'
import {
  BotTextInteractionTracker,
  formatAskUserPrompt,
  formatPlanApprovalPrompt,
  parseAskUserAnswers,
  parsePlanDecision,
} from './text-interaction'

describe('飞书文本计划审批（替代不可用长连接按钮回调）', () => {
  test('Given 同意指令 When 解析计划决定 Then 返回 approve_bypass', () => {
    for (const text of ['同意', '批准', ' /approve ', '/APPROVE', '确认执行']) {
      expect(parsePlanDecision(text)).toEqual({ action: 'approve_bypass' })
    }
  })

  test('Given 拒绝指令 When 解析计划决定 Then 返回 deny', () => {
    for (const text of ['拒绝', '/deny', '取消']) {
      expect(parsePlanDecision(text)).toEqual({ action: 'deny' })
    }
  })

  test('Given 其他自然语言修改意见 When 解析计划决定 Then 作为 feedback 回传', () => {
    expect(parsePlanDecision('不要改 src 目录，先只改测试')).toEqual({
      action: 'feedback',
      feedback: '不要改 src 目录，先只改测试',
    })
  })

  test('Given 计划请求内容 When 格式化提示 Then 包含文件名、计划摘要与三种回复方式说明', () => {
    const prompt = formatPlanApprovalPrompt({ displayName: 'plan.md', planExcerpt: '1. 修改权限\n2. 运行测试' })
    expect(prompt).toContain('plan.md')
    expect(prompt).toContain('1. 修改权限')
    expect(prompt).toContain('同意')
    expect(prompt).toContain('拒绝')
    expect(prompt).toContain('/stop')
  })
})

describe('飞书文本问答解析', () => {
  const oneQuestion: AskUserQuestion[] = [
    { question: '选择部署环境？', options: [{ label: '测试环境' }, { label: '生产环境' }] },
  ]
  const twoQuestions: AskUserQuestion[] = [
    ...oneQuestion,
    { question: '是否立即执行？', options: [{ label: '立即' }, { label: '稍后' }] },
  ]

  test('Given 单题回答序号或自定义文本 When 解析 Then 映射选项标签或自由文本', () => {
    expect(parseAskUserAnswers(oneQuestion, '2')).toEqual({ '选择部署环境？': '生产环境' })
    expect(parseAskUserAnswers(oneQuestion, '测试环境')).toEqual({ '选择部署环境？': '测试环境' })
    expect(parseAskUserAnswers(oneQuestion, '先灰度 10%')).toEqual({ '选择部署环境？': '先灰度 10%' })
  })

  test('Given 多题回答 When 用换行/分号分隔或 N: 格式提供 Then 正确解析；缺题或空答案返回 null', () => {
    expect(parseAskUserAnswers(twoQuestions, '1\n稍后')).toEqual({
      '选择部署环境？': '测试环境',
      '是否立即执行？': '稍后',
    })
    expect(parseAskUserAnswers(twoQuestions, '1；1')).toEqual({
      '选择部署环境？': '测试环境',
      '是否立即执行？': '立即',
    })
    expect(parseAskUserAnswers(twoQuestions, '1: 生产环境\n2: 稍后')).toEqual({
      '选择部署环境？': '生产环境',
      '是否立即执行？': '稍后',
    })
    // 重复题号或缺题拒绝
    expect(parseAskUserAnswers(twoQuestions, '1: 测试环境\n1: 生产环境')).toBeNull()
    expect(parseAskUserAnswers(twoQuestions, '只有一句')).toBeNull()
  })

  test('Given 问答请求 When 格式化提示 Then 列出编号选项与回复格式说明且为纯文本不含 Markdown 星号', () => {
    const text = formatAskUserPrompt(twoQuestions)
    expect(text).toContain('选择部署环境？')
    expect(text).toContain('1. 测试环境')
    expect(text).toContain('分号')
    expect(text).not.toContain('**')
    expect(formatPlanApprovalPrompt({ displayName: 'p.md', planExcerpt: 'abc' })).not.toContain('**')
  })
})

describe('BotTextInteractionTracker（发起人隔离 / 非发起人拦截 / 超时 / 幂等清理）', () => {
  function makeTrackerWithFakeTimers() {
    const timers = new Map<number, { cb: () => void; handle: { unref: () => void } }>()
    const expired: string[] = []
    let nextId = 1
    const tracker = new BotTextInteractionTracker({
      scheduleTimeout: (cb) => {
        const id = nextId++
        const handle = { unref: () => {} }
        timers.set(id, { cb, handle })
        return id
      },
      clearTimeout: (token) => {
        timers.delete(token as number)
      },
      onTimeout: (entry) => { expired.push(entry.requestId) },
    })
    return { tracker, timers, expired, fireAll: () => { for (const t of [...timers.values()]) t.cb() } }
  }

  test('Given pending 属于发起人 ou_1 When ou_2 发文本或 /stop、ou_1 发审批 Then 分别不发起人拦截、控制放行、发起人消费', () => {
    const { tracker } = makeTrackerWithFakeTimers()
    tracker.register({ requestId: 'r1', kind: 'plan', chatId: 'c1', sessionId: 's1', userId: 'ou_1' })

    expect(tracker.handleIncomingText({ chatId: 'c1', senderOpenId: 'ou_2', text: '同意' }).type).toBe('not-initiator')
    // 非发起人也不能通过无 pending 的拦截，pending 仍在
    expect(tracker.hasForChat('c1')).toBe(true)
    expect(tracker.handleIncomingText({ chatId: 'c1', senderOpenId: 'ou_2', text: '/stop' }).type).toBe('control-command')

    const own = tracker.handleIncomingText({ chatId: 'c1', senderOpenId: 'ou_1', text: '同意' })
    expect(own.type).toBe('plan-response')
    tracker.completeResolved('r1')
    // 已清理后再次输入不再命中旧 pending
    expect(tracker.handleIncomingText({ chatId: 'c1', senderOpenId: 'ou_1', text: '同意' }).type).toBe('none')
  })

  test('Given 同 chat 注册新请求或计时器超时 When 发生替换或到期 Then 返回被替换项、触发 onTimeout 并从 map 移除', () => {
    const { tracker, expired, fireAll } = makeTrackerWithFakeTimers()
    tracker.register({ requestId: 'r1', kind: 'plan', chatId: 'c1', sessionId: 's1', userId: 'ou_1' })
    const second = tracker.register({ requestId: 'r2', kind: 'plan', chatId: 'c1', sessionId: 's1', userId: 'ou_2' })
    expect(second.replaced.map((e) => e.requestId)).toEqual(['r1'])
    expect(second.entry.userId).toBe('ou_2')

    fireAll()
    expect(expired).toEqual(['r2'])
    expect(tracker.hasForChat('c1')).toBe(false)
  })

  test('Given plan 修改意见、多题缺答与有效作答 When handleIncomingText Then 返回对应决策，clearForSession 清空会话所有 pending', () => {
    const { tracker } = makeTrackerWithFakeTimers()
    tracker.register({ requestId: 'p1', kind: 'plan', chatId: 'c1', sessionId: 's1', userId: 'ou_1' })
    const fb = tracker.handleIncomingText({ chatId: 'c1', senderOpenId: 'ou_1', text: '不要改 A 文件' })
    expect(fb.type).toBe('plan-response')
    if (fb.type === 'plan-response') expect(fb.response).toEqual({ action: 'feedback', feedback: '不要改 A 文件' })

    const qs = [
      { question: '题1', options: [{ label: 'A1' }] },
      { question: '题2', options: [{ label: 'B1' }] },
    ]
    tracker.register({ requestId: 'a1', kind: 'ask', chatId: 'c1', sessionId: 's1', userId: 'ou_1', questions: qs })
    // 同 chat 旧 plan 已被替换
    expect(tracker.handleIncomingText({ chatId: 'c1', senderOpenId: 'ou_1', text: '只有一题' }).type).toBe('unparseable-answer')
    const ok = tracker.handleIncomingText({ chatId: 'c1', senderOpenId: 'ou_1', text: '1\n1' })
    expect(ok.type).toBe('ask-response')
    if (ok.type === 'ask-response') expect(ok.answers).toEqual({ '题1': 'A1', '题2': 'B1' })

    tracker.register({ requestId: 'a2', kind: 'ask', chatId: 'c1', sessionId: 's1', userId: 'ou_1', questions: qs })
    expect(tracker.clearForSession('s1').map((e) => e.requestId)).toEqual(['a2'])
    expect(tracker.hasForChat('c1')).toBe(false)
  })
})
