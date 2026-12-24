/**
 * Stop requests arriving while a run is reserved but has not reached the
 * orchestrator must be remembered. Otherwise the later run starts with no
 * active adapter query for `abort()` to cancel.
 */
export function shouldStopBeforeAgentRun(
  isStarting: boolean,
  isDispatchingQueuedRun: boolean,
): boolean {
  return isStarting || isDispatchingQueuedRun
}

/**
 * 归档等非删除场景的停止决策：与普通 /stop 一样在 preflight/队列派发窗口写入一次性
 * stoppedBeforeRun 标志拦截随后启动的 run（completeBeforeRun 消费一次后即失效，不影响后续手动恢复），
 * 同时不写永久删除墓碑。
 */
export async function stopSessionForArchiveWithDeps(
  sessionId: string,
  deps: {
    isStarting: (id: string) => boolean
    isDispatching: (id: string) => boolean
    stop: (id: string, stopBeforeRun: boolean) => void | Promise<void>
  },
): Promise<void> {
  const stopBeforeRun = shouldStopBeforeAgentRun(
    deps.isStarting(sessionId),
    deps.isDispatching(sessionId),
  )
  await deps.stop(sessionId, stopBeforeRun)
}
