/**
 * 全局当前项目（settings.agentWorkspaceId / currentAgentWorkspaceIdAtom）保护工具。
 *
 * Bot 专属工作区（workspace.botId 非空）与 Bot 会话（session.botId 非空）绝不能被设为
 * 用户全局当前项目，否则新建普通会话会落进隐藏 Bot 目录并产生无 botId 的孤儿会话。
 */

export interface WorkspaceBotRef {
  id: string
  slug?: string
  botId?: string
  archived?: boolean
}

export interface SessionWorkspaceBotRef {
  workspaceId?: string
  botId?: string
}

/** 计算切会话/切 Tab 时允许同步到全局当前项目的工作区 ID；Bot 相关返回 undefined */
export function resolveSyncableGlobalWorkspaceId(
  session: SessionWorkspaceBotRef | undefined,
  workspaces: readonly WorkspaceBotRef[],
): string | undefined {
  if (!session?.workspaceId || session.botId) return undefined
  const ws = workspaces.find((w) => w.id === session.workspaceId)
  if (ws?.botId) return undefined
  return session.workspaceId
}

/**
 * 会话迁移工作区的 Bot 边界校验：
 * - 普通会话（无 botId）不能迁入带 botId 的 Bot 专属工作区；
 * - Bot 会话只能留在其所属 Bot（workspace.botId === session.botId）的专属工作区。
 * 失败抛出稳定错误码开头的 Error。
 */
export function assertSessionWorkspaceMoveAllowed(
  sessionBotId: string | undefined,
  targetWorkspaceBotId: string | undefined,
): void {
  if (!sessionBotId && targetWorkspaceBotId) {
    throw new Error('session_move_bot_workspace_forbidden: 普通会话不能迁入 Bot 专属工作区')
  }
  if (sessionBotId && sessionBotId !== targetWorkspaceBotId) {
    throw new Error('session_move_bot_mismatch: Bot 会话不能迁出所属 Bot 的工作区')
  }
}

/** 选择回退的非 Bot 普通活跃项目（优先 preferredId，其次 slug='default'，再第一个活跃普通项目） */
export function resolveNonBotFallbackWorkspaceId(
  workspaces: readonly WorkspaceBotRef[],
  preferredId?: string | null,
): string | null {
  const activeNonBot = workspaces.filter((w) => !w.botId && !w.archived)
  if (preferredId && activeNonBot.some((w) => w.id === preferredId)) return preferredId
  const defaultWs = activeNonBot.find((w) => w.slug === 'default')
  return defaultWs?.id ?? activeNonBot[0]?.id ?? null
}
