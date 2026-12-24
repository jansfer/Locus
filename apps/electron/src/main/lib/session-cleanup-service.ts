/**
 * 会话与工作区删除/归档的标准清理管线（供 ipc.ts 项目删除与 Bot 删除共用）。
 *
 * 明确区分两种停止：
 * - 归档保留历史：无墓碑停止（stopAgentForArchive）+ 清理权限/问答/计划 pending 与队列；
 * - 彻底删除记录：写删除墓碑 stopAgentAndDrain + 浏览器/终端/权限清理 + 删除会话记录 + 释放 watcher。
 */

import { dirname } from 'node:path'
import {
  getWorkspaceAttachedDirectories,
  getWorkspaceAttachedFiles,
  listAgentWorkspaces,
} from './agent-workspace-manager'
import { deleteAgentSession, getAgentSessionMeta, listAgentSessions } from './agent-session-manager'
import {
  clearAgentQueuedMessages,
  stopAgentAndDrain,
  stopAgentForArchive,
} from './agent-service'
import { browserController } from './browser-controller'
import { closeTerminalsForSession } from './terminal-service'
import { permissionService } from './agent-permission-service'
import { askUserService } from './agent-ask-user-service'
import { exitPlanService } from './agent-exit-plan-service'
import { unwatchAttachedDirectory, watchAttachedDirectory } from './workspace-watcher'
import { dingtalkBridgeManager } from './dingtalk-bridge-manager'
import { wechatBridge } from './wechat-bridge'
import { feishuBridgeManager } from './feishu-bridge-manager'

export function releaseDirectoryWatcherIfUnreferenced(dirPath: string): void {
  const isStillReferenced = listAgentWorkspaces().some((workspace) =>
    workspace.projectRootPath === dirPath
    || getWorkspaceAttachedDirectories(workspace.slug).includes(dirPath)
    || getWorkspaceAttachedFiles(workspace.slug).some((filePath) => dirname(filePath) === dirPath),
  ) || listAgentSessions().some((session) =>
    session.attachedDirectories?.includes(dirPath)
    || session.attachedFiles?.some((filePath) => dirname(filePath) === dirPath),
  )

  if (!isStillReferenced) unwatchAttachedDirectory(dirPath)
}

export function releaseAttachedFileWatchers(filePaths: readonly string[] | undefined): void {
  for (const dirPath of new Set((filePaths ?? []).map((filePath) => dirname(filePath)))) {
    releaseDirectoryWatcherIfUnreferenced(dirPath)
  }
}

export { watchAttachedDirectory }

/** 归档前停止（不写删除墓碑、不阻塞后续手动恢复），清掉 pending 审批/问答与队列消息 */
export async function stopSessionsWithoutTombstone(sessionIds: readonly string[]): Promise<void> {
  await Promise.all(sessionIds.map(async (sessionId) => {
    permissionService.clearSessionPending(sessionId)
    askUserService.clearSessionPending(sessionId)
    exitPlanService.clearSessionPending(sessionId)
    clearAgentQueuedMessages(sessionId)
    await stopAgentForArchive(sessionId)
  }))
}

/** 与 ipc.ts 标准删除会话一致：墓碑 + drain + 浏览器/终端/权限清理 + 删除记录 + 释放文件 watcher */
export async function deleteSessionsWithStandardCleanup(sessionIds: readonly string[]): Promise<void> {
  const attachedFiles: string[] = []
  for (const sessionId of sessionIds) {
    const files = getAgentSessionMeta(sessionId)?.attachedFiles
    if (files) attachedFiles.push(...files)
  }

  for (const sessionId of sessionIds) {
    // 先清理阻塞中的审批/问答 Promise，保证 drain 立即收束
    askUserService.clearSessionPending(sessionId)
    exitPlanService.clearSessionPending(sessionId)
    await Promise.all([stopAgentAndDrain(sessionId), browserController.deleteSession(sessionId)])
    permissionService.clearSessionWhitelist(sessionId)
    permissionService.clearSessionPending(sessionId)
    clearAgentQueuedMessages(sessionId)
    closeTerminalsForSession(sessionId)
    deleteAgentSession(sessionId)
  }

  releaseAttachedFileWatchers(attachedFiles)
}

/** 清理指向已删除工作区/会话的各 IM Bridge 绑定，返回移除总数 */
export function removeBridgeBindingsForWorkspaceAndSessions(
  workspaceId: string,
  sessionIds: readonly string[],
): { total: number; feishu: number; dingtalk: number; wechat: number } {
  const dingtalk = dingtalkBridgeManager.removeBindingsForDeletedWorkspace(workspaceId, sessionIds)
  const wechat = wechatBridge.removeBindingsForDeletedWorkspace(workspaceId, sessionIds)
  const feishu = feishuBridgeManager.removeBindingsForDeletedWorkspace(workspaceId, sessionIds)
  return { total: dingtalk + wechat + feishu, feishu, dingtalk, wechat }
}

/** 仅按已删会话 ID 清理桥接绑定（不触碰其它工作区绑定）的哨兵 workspaceId */
export const DELETED_SESSIONS_ONLY_WORKSPACE_ID = '__locus_deleted_sessions_only__'
