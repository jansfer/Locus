/**
 * Automation 绑定 BotProfile 的运行目标解析（纯函数，供调度器与测试使用）。
 */

export interface AutomationBotProfileShape {
  homeWorkspaceId: string
  channelId?: string
  modelId?: string
  paused: boolean
}

export type AutomationBotTargetResolution =
  | { skip: true; reason: string }
  | { skip: false; botId?: string; workspaceId?: string; channelId: string; modelId?: string }

export function resolveAutomationBotRunTarget(input: {
  botId?: string
  bot?: AutomationBotProfileShape | null
  channelId: string
  modelId?: string
  workspaceId?: string
}): AutomationBotTargetResolution {
  if (!input.botId) {
    return {
      skip: false,
      workspaceId: input.workspaceId,
      channelId: input.channelId,
      modelId: input.modelId,
    }
  }
  if (!input.bot) {
    return { skip: true, reason: '所属 Bot 已删除' }
  }
  if (input.bot.paused) {
    return { skip: true, reason: '所属 Bot 已暂停' }
  }
  return {
    skip: false,
    botId: input.botId,
    workspaceId: input.bot.homeWorkspaceId,
    channelId: input.bot.channelId ?? input.channelId,
    modelId: input.bot.modelId ?? input.modelId,
  }
}

/** 创建 Automation 时按 Bot 补齐默认工作区与渠道 */
export function resolveAutomationBotCreateDefaults(
  input: { botId?: string; workspaceId?: string; channelId?: string },
  bot?: Pick<AutomationBotProfileShape, 'homeWorkspaceId' | 'channelId' | 'paused'> | null,
): { botId?: string; workspaceId?: string; channelId?: string } {
  if (!input.botId) return { workspaceId: input.workspaceId, channelId: input.channelId }
  return {
    botId: input.botId,
    // Bot 任务工作区强制锁定为 Bot 专属工作区，忽略调用方传入的其它 workspaceId
    workspaceId: bot ? bot.homeWorkspaceId : input.workspaceId,
    channelId: input.channelId ?? bot?.channelId,
  }
}

/** updateAutomation 中应用 botId 变更；botId 改变时清空 lastSessionId 防止跨 Bot 复用 */
export function applyAutomationBotFields(
  target: { botId?: string; lastSessionId?: string },
  input: { botId?: string },
): void {
  if (input.botId === undefined) return
  const nextBotId = input.botId || undefined
  if (nextBotId !== target.botId) {
    target.botId = nextBotId
    target.lastSessionId = undefined
  }
}

/**
 * Automation UPDATE 时的 Bot 字段拼装规则：
 * - botId 未传沿用 existingBotId，传 '' 表示清除归属；
 * - 有 Bot 归属时 workspaceId 强制为 bot.homeWorkspaceId；
 * - channelId 显式传入则用显式值，未传时回退 bot.channelId（再退 existing.channelId），不回退旧会话渠道。
 */
export function resolveAutomationBotUpdateFields(input: {
  inputBotId?: string
  existingBotId?: string
  inputWorkspaceId?: string
  inputChannelId?: string
  existingChannelId: string
  bot?: Pick<AutomationBotProfileShape, 'homeWorkspaceId' | 'channelId' | 'paused'> | null
}): { botId?: string; workspaceId?: string; channelId?: string } {
  const effectiveBotId = input.inputBotId !== undefined
    ? input.inputBotId || undefined
    : input.existingBotId
  if (!effectiveBotId) {
    return { workspaceId: input.inputWorkspaceId, channelId: input.inputChannelId }
  }
  return {
    botId: effectiveBotId,
    workspaceId: input.bot ? input.bot.homeWorkspaceId : input.inputWorkspaceId,
    channelId: input.inputChannelId ?? input.bot?.channelId ?? input.existingChannelId,
  }
}

/** 调度器新建 Automation 会话时写入的元数据补丁（绑定 Bot 时打上 botId） */
export function buildAutomationSessionMetaPatch(
  automationId: string,
  botId?: string,
): { sourceAutomationId: string; botId?: string } {
  return {
    sourceAutomationId: automationId,
    ...(botId ? { botId } : {}),
  }
}

/** 复用 Automation 上次会话时，绑定 Bot 的任务只能复用同一 Bot 的会话 */
export function canReuseAutomationSessionForBot(
  lastSessionBotId: string | undefined,
  botId: string | undefined,
  baseReusable: boolean,
): boolean {
  if (!baseReusable) return false
  if (botId === undefined) return true
  return lastSessionBotId === botId
}
