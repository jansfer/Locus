/**
 * 飞书长连接下的文本审批与问答解析（纯函数）。
 *
 * 背景：飞书 Bridge 当前通过 LarkChannel 长连接收消息，cardAction 按钮回调不可用
 * （见 feishu-bridge.ts 注释：按钮点击报 200340）。而 plan 模式下 ExitPlanMode 与
 * AskUserQuestion 会阻塞等待响应，因此用「发送说明消息 + 解析用户文本回复」闭环。
 */

import type { AskUserQuestion } from '@proma/shared'

export const FEISHU_INTERACTION_TTL_MS = 15 * 60 * 1000

export type PlanDecision =
  | { action: 'approve_bypass' | 'deny' }
  | { action: 'feedback'; feedback: string }

const APPROVE_WORDS = new Set(['同意', '批准', '确认', '可以', '执行', '确认执行', '/approve', 'approve', 'ok', 'yes'])
const DENY_WORDS = new Set(['拒绝', '取消', '不同意', '/deny', 'deny', 'no'])

export function parsePlanDecision(text: string): PlanDecision {
  const trimmed = text.trim()
  const lower = trimmed.toLowerCase()
  if (APPROVE_WORDS.has(lower) || APPROVE_WORDS.has(trimmed)) {
    return { action: 'approve_bypass' }
  }
  if (DENY_WORDS.has(lower) || DENY_WORDS.has(trimmed)) {
    return { action: 'deny' }
  }
  return { action: 'feedback', feedback: trimmed }
}

export function formatPlanApprovalPrompt(input: { displayName?: string; planExcerpt?: string }): string {
  const title = input.displayName || '执行计划'
  const excerpt = input.planExcerpt?.trim()
  const body = excerpt
    ? `**待审批计划：${title}**\n\n${excerpt.length > 2200 ? `${excerpt.slice(0, 2200)}\n…（计划较长已截断，完整内容可在 Locus 会话中查看）` : excerpt}`
    : `**待审批计划：${title}**`
  return [
    body,
    '',
    '请直接回复消息进行审批（15 分钟内有效）：',
    '- 回复「同意」或 /approve：批准并按此计划执行',
    '- 回复「拒绝」或 /deny：拒绝该计划',
    '- 直接回复其他文字：作为修改意见发回 Agent 重新调整计划',
    '- 发送 /stop：立即终止本次任务',
  ].join('\n')
}

export function formatAskUserPrompt(questions: readonly AskUserQuestion[]): string {
  const blocks = questions.map((q, i) => {
    const opts = q.options.length > 0
      ? q.options.map((o, j) => `  ${j + 1}. ${o.label}${o.description ? `（${o.description}）` : ''}`).join('\n')
      : '  （开放回答）'
    return `${i + 1}. ${q.question}${q.multiSelect ? '（可多选）' : ''}\n${opts}`
  })
  return [
    '**Bot 需要你补充信息：**',
    '',
    ...blocks,
    '',
    questions.length === 1
      ? '请直接回复选项序号（如 1）、选项名称或你的想法（15 分钟内有效）。'
      : '请按顺序每题一行（或用分号分隔）回复各题答案/序号，也可用「题号: 答案」格式（15 分钟内有效）。',
  ].join('\n')
}

function resolveOneAnswer(q: AskUserQuestion, raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed)
    if (idx >= 1 && idx <= q.options.length) return q.options[idx - 1]!.label
  }
  const exact = q.options.find((o) => o.label === trimmed)
  if (exact) return exact.label
  if (q.multiSelect) {
    const parts = trimmed.split(/[,，、]+/).map((s) => s.trim()).filter(Boolean)
    const labels = parts.map((p) => {
      if (/^\d+$/.test(p)) {
        const idx = Number(p)
        if (idx >= 1 && idx <= q.options.length) return q.options[idx - 1]!.label
      }
      return q.options.find((o) => o.label === p)?.label ?? p
    })
    if (labels.length > 0) return labels.join(', ')
  }
  return trimmed
}

export function parseAskUserAnswers(
  questions: readonly AskUserQuestion[],
  text: string,
): Record<string, string> | null {
  if (questions.length === 0) return null
  const trimmed = text.trim()
  if (!trimmed) return null

  if (questions.length === 1) {
    const ans = resolveOneAnswer(questions[0]!, trimmed)
    return ans ? { [questions[0]!.question]: ans } : null
  }

  const segments = trimmed.split(/\r?\n|；|;/).map((s) => s.trim()).filter(Boolean)
  const answers: Record<string, string> = {}

  // 支持「2: 答案」格式（题号可乱序，但必须不重不漏覆盖所有题）
  const prefixed = segments.filter((s) => /^\d+\s*[:：]/.test(s))
  if (prefixed.length > 0) {
    if (segments.length !== questions.length || prefixed.length !== questions.length) return null
    const seenIndices = new Set<number>()
    for (const seg of segments) {
      const m = seg.match(/^(\d+)\s*[:：]\s*(.+)$/)
      if (!m) return null
      const qi = Number(m[1]) - 1
      if (seenIndices.has(qi)) return null
      seenIndices.add(qi)
      const q = questions[qi]
      if (!q) return null
      const ans = resolveOneAnswer(q, m[2]!)
      if (!ans) return null
      answers[q.question] = ans
    }
    return Object.keys(answers).length === questions.length ? answers : null
  }

  if (segments.length !== questions.length) return null
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]!
    const ans = resolveOneAnswer(q, segments[i]!)
    if (!ans) return null
    answers[q.question] = ans
  }
  return answers
}
