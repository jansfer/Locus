/**
 * Locus Bot 生产服务接线层。
 *
 * 把纯逻辑 BotProfileManager 接到真实的 AgentWorkspace / AgentSession / Automation /
 * 飞书配置存储上。运行时钩子（重启飞书 Bridge、停会话、广播）由 bot-ipc.ts 注入，
 * 避免与 Bridge/AgentService 形成顶层循环依赖。
 */

import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { resolveNonBotFallbackWorkspaceId, type BotProfile } from '@proma/shared'
import { getAgentWorkspacePath, getBotsPath, getFeishuBotBindingsPath } from './config-paths'
import { writeJsonFileAtomic } from './safe-file'
import { createBotProfileManager } from './bot-profile-manager'
import { buildBotContextPrompt } from './bot-prompt-builder'
import {
  clearAgentWorkspaceProjectRoot,
  createAgentWorkspace,
  deleteAgentWorkspace,
  getAgentWorkspace,
  listAgentWorkspaces,
  relinkAgentWorkspaceProjectRoot,
  updateAgentWorkspace,
} from './agent-workspace-manager'
import {
  createAgentSession,
  getAgentSessionMeta,
  listAgentSessions,
  moveSessionToWorkspace,
  updateAgentSessionMeta,
} from './agent-session-manager'
import { watchAttachedDirectory } from './workspace-watcher'
import {
  deleteSessionsWithStandardCleanup,
  DELETED_SESSIONS_ONLY_WORKSPACE_ID,
  releaseDirectoryWatcherIfUnreferenced,
  removeBridgeBindingsForWorkspaceAndSessions,
  stopSessionsWithoutTombstone,
} from './session-cleanup-service'
import { updateAutomation, listAutomations } from './automation-manager'
import { getFeishuBotById, getFeishuMultiBotConfig, setFeishuBotProfileBinding } from './feishu-config'
import { getSettings, updateSettings } from './settings-service'

export interface BotRuntimeHooks {
  /** 绑定关系变化后按最新配置重启或停止对应飞书 Bridge */
  restartOrStopFeishuApp?: (feishuBotId: string) => void
  /** 会话被迁出 Bot 目录到普通工作区后同步其飞书 Bridge 绑定 */
  syncFeishuWorkspaceForSession?: (sessionId: string, workspaceId: string) => void
  onBotsChanged?: (event: { type: 'created' | 'updated' | 'deleted'; botId: string }) => void
  onAutomationsChanged?: () => void
}

let runtimeHooks: BotRuntimeHooks = {}

export function initBotRuntimeHooks(hooks: BotRuntimeHooks): void {
  runtimeHooks = { ...runtimeHooks, ...hooks }
}

function emitBotsChanged(type: 'created' | 'updated' | 'deleted', botId: string): void {
  runtimeHooks.onBotsChanged?.({ type, botId })
}

/** 备份并重置某个飞书应用持久化的 chat 绑定，防止切换 Bot 边界后复用旧工作区会话 */
function resetFeishuChatBindingsFile(feishuBotId: string): void {
  try {
    const p = getFeishuBotBindingsPath(feishuBotId)
    if (existsSync(p)) {
      copyFileSync(p, `${p}.pre-bot-${Date.now()}.bak`)
      writeJsonFileAtomic(p, [])
      console.log(`[Bot 飞书绑定] 已备份并清空飞书应用 ${feishuBotId} 的旧聊天绑定，避免跨 Bot 串用会话`)
    }
  } catch (error) {
    console.error('[Bot 飞书绑定] 备份/重置飞书聊天绑定文件失败:', error)
  }
}

/** 计算不与其他工作区冲突的 Bot 专属工作区显示名 */
function resolveUniqueBotWorkspaceName(botName: string, excludeWorkspaceId: string): string {
  const names = new Set(
    listAgentWorkspaces().filter((w) => w.id !== excludeWorkspaceId).map((w) => w.name),
  )
  const base = `${botName}（Bot）`
  if (!names.has(base)) return base
  let n = 2
  while (names.has(`${base} ${n}`)) n += 1
  return `${base} ${n}`
}

export const botProfileManager = createBotProfileManager({
  filePath: getBotsPath(),
  workspaceRootResolver: (slug) => getAgentWorkspacePath(slug),
  createWorkspace: async (input) =>
    createAgentWorkspace(
      { name: input.name, projectRootPath: input.projectRootPath },
      { botId: input.botId, slugOverride: input.slug },
    ),
  getWorkspace: (id) => getAgentWorkspace(id),
  deleteWorkspace: (id) => {
    const prevRoot = getAgentWorkspace(id)?.projectRootPath
    deleteAgentWorkspace(id, { allowBotWorkspace: true })
    // 工作区索引已移除后释放项目目录 watcher；同时清理仍指向该工作区的 IM 绑定
    removeBridgeBindingsForWorkspaceAndSessions(id, [])
    if (prevRoot) releaseDirectoryWatcherIfUnreferenced(prevRoot)
  },
  setWorkspaceProjectRoot: async (id, projectRootPath) => {
    const prevRoot = getAgentWorkspace(id)?.projectRootPath
    if (projectRootPath) {
      const updated = await relinkAgentWorkspaceProjectRoot(id, projectRootPath)
      if (updated.projectRootPath) watchAttachedDirectory(updated.projectRootPath)
    } else {
      await clearAgentWorkspaceProjectRoot(id)
    }
    if (prevRoot && prevRoot !== projectRootPath) {
      releaseDirectoryWatcherIfUnreferenced(prevRoot)
    }
  },
  renameWorkspace: async (workspaceId, botName) => {
    const nextName = resolveUniqueBotWorkspaceName(botName, workspaceId)
    await updateAgentWorkspace(workspaceId, { name: nextName })
  },
  getSession: (id) => getAgentSessionMeta(id),
  createSession: (input) =>
    createAgentSession(input.title, input.channelId, input.workspaceId, input.modelId, 'project', 'root', false),
  updateSessionMeta: (id, updates) => updateAgentSessionMeta(id, updates),
  listSessionsByBotId: (botId) => listAgentSessions().filter((s) => s.botId === botId),
  stopSessionsByIds: (sessionIds) => stopSessionsWithoutTombstone(sessionIds),
  deleteSessionsByIds: async (sessionIds) => {
    await deleteSessionsWithStandardCleanup(sessionIds)
    removeBridgeBindingsForWorkspaceAndSessions(DELETED_SESSIONS_ONLY_WORKSPACE_ID, sessionIds)
  },
  relocateForeignSessionsFromWorkspace: async (workspaceId, botId) => {
    const foreign = listAgentSessions().filter((s) => s.workspaceId === workspaceId && s.botId !== botId)
    if (foreign.length === 0) return
    const fallbackId = resolveNonBotFallbackWorkspaceId(
      listAgentWorkspaces().filter((w) => w.id !== workspaceId),
      null,
    )
    if (!fallbackId) {
      throw new Error('bot_workspace_no_fallback: 没有可用于迁移工作区内其他会话的普通项目，已中止彻底删除（未删任何数据）')
    }
    for (const s of foreign) {
      // 普通会话迁入普通工作区符合迁移边界；若混入异常跨 Bot 会话，moveSessionToWorkspace 会在删任何数据前抛错中止
      moveSessionToWorkspace(s.id, fallbackId)
      runtimeHooks.syncFeishuWorkspaceForSession?.(s.id, fallbackId)
    }
  },
  cleanupBotReferences: (botId, homeWorkspaceId) => {
    // 暂停归属该 Bot 的定时任务（保留历史供查看）
    for (const a of listAutomations().filter((a) => a.botId === botId && a.active)) {
      updateAutomation({ id: a.id, active: false })
    }
    runtimeHooks.onAutomationsChanged?.()

    // 解除所有指向该 Bot 的飞书应用绑定并重启对应 Bridge
    for (const fsBot of getFeishuMultiBotConfig().bots) {
      if (fsBot.botProfileId === botId) {
        setFeishuBotProfileBinding(fsBot.id, undefined)
        resetFeishuChatBindingsFile(fsBot.id)
        runtimeHooks.restartOrStopFeishuApp?.(fsBot.id)
      }
    }

    // 若全局默认项目正指向该 Bot 的专属工作区，回退到普通默认项目
    if (homeWorkspaceId && getSettings().agentWorkspaceId === homeWorkspaceId) {
      const fallbackId = resolveNonBotFallbackWorkspaceId(
        listAgentWorkspaces().filter((w) => w.botId !== botId),
        null,
      )
      updateSettings({ agentWorkspaceId: fallbackId ?? undefined })
    }
    emitBotsChanged('deleted', botId)
  },
})

export function notifyBotChanged(type: 'created' | 'updated' | 'deleted', botId: string): void {
  emitBotsChanged(type, botId)
}

/** 绑定/解绑飞书应用到 Locus Bot，重启对应 Bridge 使新配置立即生效 */
export function bindFeishuAppToProfile(botProfileId: string | null, feishuBotId: string) {
  const fsApp = getFeishuBotById(feishuBotId)
  if (!fsApp) throw new Error(`feishu_bot_not_found: 飞书应用不存在（${feishuBotId}）`)

  if (botProfileId) {
    const bot = botProfileManager.getById(botProfileId)
    if (!bot) throw new Error(`bot_not_found: Bot 不存在（${botProfileId}）`)
  }

  const current = fsApp.botProfileId ?? null
  if (current === botProfileId) return fsApp

  const updated = setFeishuBotProfileBinding(feishuBotId, botProfileId ?? undefined)
  resetFeishuChatBindingsFile(feishuBotId)
  runtimeHooks.restartOrStopFeishuApp?.(feishuBotId)
  return updated
}

/** 使用 sharp 缩放裁剪并保存 Bot 头像（256×256 PNG），返回最新档案 */
export async function uploadBotAvatar(
  botId: string,
  dataBase64: string,
  extension: 'png' | 'jpg' | 'jpeg' | 'webp',
): Promise<BotProfile> {
  if (!['png', 'jpg', 'jpeg', 'webp'].includes(extension)) {
    throw new Error('bot_avatar_invalid: 仅支持 PNG/JPG/WebP 图片')
  }
  if (typeof dataBase64 !== 'string' || !dataBase64 || dataBase64.length > 20 * 1024 * 1024) {
    throw new Error('bot_avatar_invalid: 图片数据为空或超过 15MB 限制')
  }
  const buf = Buffer.from(dataBase64, 'base64')
  let png: Buffer
  try {
    png = await sharp(buf, { limitInputPixels: 40_000_000 }).rotate().resize(256, 256, { fit: 'cover' }).png().toBuffer()
  } catch {
    throw new Error('bot_avatar_invalid: 图片解码失败或像素尺寸超限，请选择有效的图片文件')
  }
  const updated = await botProfileManager.saveAvatarPng(botId, png)
  emitBotsChanged('updated', botId)
  return updated
}

export function getBotAvatarDataUrl(botId: string): string | null {
  const p = botProfileManager.getAvatarFilePath(botId)
  if (!p) return null
  return `data:image/png;base64,${readFileSync(p).toString('base64')}`
}

/** 编排器每次运行构建 Bot 系统提示词段（读取最新 SOUL.md 与 memory/MEMORY.md） */
export function buildBotSystemPromptSection(
  botId: string,
  opts: { place: 'desktop' | 'automation' | 'feishu' | 'slack'; isHomeOrDesktopSession: boolean },
): string {
  const bot = botProfileManager.getById(botId)
  if (!bot) return ''
  const ws = getAgentWorkspace(bot.homeWorkspaceId)
  if (!ws) return ''
  const root = getAgentWorkspacePath(ws.slug)
  const soulPath = join(root, 'SOUL.md')
  const memoryDir = join(root, 'memory')
  const memoryIndexPath = join(memoryDir, 'MEMORY.md')
  const soul = existsSync(soulPath) ? readFileSync(soulPath, 'utf-8') : null
  const memoryIndex = existsSync(memoryIndexPath) ? readFileSync(memoryIndexPath, 'utf-8') : null
  return buildBotContextPrompt({
    name: bot.name,
    purpose: bot.purpose,
    soul,
    soulPath,
    memoryDir,
    memoryIndex,
    place: opts.place,
    isHomeOrDesktopSession: opts.isHomeOrDesktopSession,
  })
}
