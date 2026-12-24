import { describe, expect, test } from 'bun:test'
import type { AskUserQuestion } from '@proma/shared'
import {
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

  test('Given 问答请求 When 格式化提示 Then 列出编号选项与回复格式说明', () => {
    const text = formatAskUserPrompt(twoQuestions)
    expect(text).toContain('选择部署环境？')
    expect(text).toContain('1. 测试环境')
    expect(text).toContain('分号')
  })
})
