import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentAskUserService } from './agent-ask-user-service'
import { AgentExitPlanService } from './agent-exit-plan-service'

describe('AskUser / ExitPlan 外部取消通知（供外部 Bridge 清理过期 pending）', () => {
  test('Given AskUser 挂起 When signal abort 或 clearSessionPending Then 回调 onCancelled 一次且 Promise deny', async () => {
    const svc = new AgentAskUserService()
    const cancelled: string[] = []
    const ac = new AbortController()
    const opts = { onCancelled: (sid: string, rid: string) => { cancelled.push(`${sid}:${rid}`) } }
    const p = svc.handleAskUserQuestion(
      's1',
      { questions: [{ question: '选什么？', options: [{ label: 'A' }] }] },
      ac.signal,
      () => {},
      opts,
    )
    const req = svc.getPendingRequests()[0]!
    ac.abort()
    const res = await p
    expect(res.behavior).toBe('deny')
    expect(cancelled).toEqual([`s1:${req.requestId}`])

    // 第二次请求通过 clearSessionPending 取消
    const p2 = svc.handleAskUserQuestion(
      's1',
      { questions: [{ question: '选什么？', options: [{ label: 'A' }] }] },
      new AbortController().signal,
      () => {},
      opts,
    )
    svc.clearSessionPending('s1')
    await p2
    expect(cancelled).toHaveLength(2)

    // 正常回答不触发 onCancelled
    const p3 = svc.handleAskUserQuestion(
      's1',
      { questions: [{ question: '选什么？', options: [{ label: 'A' }] }] },
      new AbortController().signal,
      () => {},
      opts,
    )
    const r3 = svc.getPendingRequests()[0]!
    svc.respondToAskUser(r3.requestId, { '选什么？': 'A' })
    await p3
    expect(cancelled).toHaveLength(2)
  })

  test('Given ExitPlan 挂起 When abort 或 clearSessionPending Then 回调 onCancelled；正常 respond 不触发', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exit-plan-test-'))
    try {
      const planFile = join(dir, 'plan.md')
      writeFileSync(planFile, '# 计划\n步骤 1')
      const svc = new AgentExitPlanService()
      const cancelled: string[] = []
      const ac = new AbortController()
      const opts = {
        planDirectory: dir,
        onCancelled: (sid: string, rid: string) => { cancelled.push(`${sid}:${rid}`) },
      }
      const p = svc.handleExitPlanMode('s2', { planFile }, ac.signal, () => {}, opts)
      const req = svc.getPendingRequests()[0]!
      ac.abort()
      const res = await p
      expect(res.behavior).toBe('deny')
      expect(cancelled).toEqual([`s2:${req.requestId}`])

      const p2 = svc.handleExitPlanMode('s2', { planFile }, new AbortController().signal, () => {}, opts)
      svc.clearSessionPending('s2')
      await p2
      expect(cancelled).toHaveLength(2)

      const p3 = svc.handleExitPlanMode('s2', { planFile }, new AbortController().signal, () => {}, opts)
      const r3 = svc.getPendingRequests()[0]!
      svc.respondToExitPlanMode({ requestId: r3.requestId, action: 'approve_bypass' })
      await p3
      expect(cancelled).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
