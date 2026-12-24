import { describe, expect, test } from 'bun:test'
import { shouldStopBeforeAgentRun, stopSessionForArchiveWithDeps } from './agent-stop-policy'

describe('stopAgentForArchive preflight 窗口拦截', () => {
  test('Given 会话已 reserve 正在 preflight 尚未进入 activeSessions When 归档停止 Then 传入 stopBeforeRun=true 拦截随后启动且下次手动发送不受阻', async () => {
    let starting = true
    const stoppedBeforeRun = new Set<string>()
    const stopCalls: Array<{ id: string; flag: boolean }> = []

    const simulateStop = (id: string, flag: boolean): void => {
      stopCalls.push({ id, flag })
      if (flag) stoppedBeforeRun.add(id)
    }
    const simulateSendRun = (id: string): 'blocked' | 'started' => {
      // 与 orchestrator.completeBeforeRun 相同：一次性消费 stoppedBeforeRun
      if (stoppedBeforeRun.delete(id)) return 'blocked'
      return 'started'
    }

    // 桌面发送 IPC 已 reserveAgentSessionStart，正在 await 飞书 Session 镜像（数秒窗口）
    await stopSessionForArchiveWithDeps('s-preflight', {
      isStarting: (id) => starting && id === 's-preflight',
      isDispatching: () => false,
      stop: simulateStop,
    })
    expect(stopCalls).toEqual([{ id: 's-preflight', flag: true }])

    // preflight 结束后 run 尝试进入 sendMessage：被一次性标志拦截
    starting = false
    expect(simulateSendRun('s-preflight')).toBe('blocked')
    // 标志已被消费：用户后续手动恢复会话再次发送不会被误拦截
    expect(simulateSendRun('s-preflight')).toBe('started')
  })

  test('Given 空闲会话（未 starting 未 dispatching）When 归档停止 Then 不写 stopBeforeRun 标志，不影响手动发送', async () => {
    const calls: boolean[] = []
    await stopSessionForArchiveWithDeps('s-idle', {
      isStarting: () => false,
      isDispatching: () => false,
      stop: (_id, flag) => { calls.push(flag) },
    })
    expect(calls).toEqual([false])
    expect(shouldStopBeforeAgentRun(false, false)).toBe(false)
  })

  test('Given 队列正在 dispatch When 归档停止 Then 同样写 stopBeforeRun=true', async () => {
    let flagArg: boolean | undefined
    await stopSessionForArchiveWithDeps('s-queue', {
      isStarting: () => false,
      isDispatching: () => true,
      stop: (_id, flag) => { flagArg = flag },
    })
    expect(flagArg).toBe(true)
  })
})
