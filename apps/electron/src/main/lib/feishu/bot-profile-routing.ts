/**
 * 飞书应用绑定 Locus BotProfile 时的准入与路由规则（纯函数，可独立测试）。
 *
 * 要点：
 * - 单一事实源在 FeishuBotConfig.botProfileId；未设置时完全保持原有飞书 Bridge 行为。
 * - 绑定后每条入站消息（含已有绑定 chat 内的消息、斜杠命令）都先过 Who can ask 白名单；
 *   open_id 在飞书中按应用隔离，因此成员可通过 externalWorkspaceId（存内部 FeishuBotConfig.id）限定来源应用。
 */

import type { BotProfile } from '@proma/shared'

export type FeishuBotAdmission =
  | { action: 'legacy' }
  | { action: 'allow' }
  | { action: 'reject'; reason: 'bot-paused' | 'bot-missing' | 'not-allowed' }

export const FEISHU_REJECTION_NOTICE_COOLDOWN_MS = 10 * 60 * 1000

export function decideFeishuBotAdmission(input: {
  feishuBotConfigId: string
  boundBotProfileId?: string
  bot?: BotProfile | null
  senderOpenId: string
}): FeishuBotAdmission {
  if (!input.boundBotProfileId) return { action: 'legacy' }
  if (!input.bot) return { action: 'reject', reason: 'bot-missing' }
  if (input.bot.paused) return { action: 'reject', reason: 'bot-paused' }
  if (!input.senderOpenId || input.senderOpenId === 'unknown') {
    return { action: 'reject', reason: 'not-allowed' }
  }
  const allowed = input.bot.members.some((m) =>
    m.source === 'feishu'
    && m.externalUserId === input.senderOpenId
    && (!m.externalWorkspaceId || m.externalWorkspaceId === input.feishuBotConfigId))
  return allowed ? { action: 'allow' } : { action: 'reject', reason: 'not-allowed' }
}

/** 冷却期内对同一用户只发一次拒绝提示，避免群聊刷屏 */
/** 静默记录与被拒绝提示分开的冷却 key，避免静默拦截占用拒绝提示的发送配额 */
export function buildRejectionThrottleKey(
  kind: 'notice' | 'record',
  chatId: string,
  senderOpenId: string,
  botProfileId?: string,
): string {
  return `${kind}:${botProfileId ?? 'none'}:${chatId}:${senderOpenId}`
}

export function shouldSendFeishuRejectionNotice(
  lastNotifiedAtMs: number | undefined,
  nowMs: number,
  cooldownMs = FEISHU_REJECTION_NOTICE_COOLDOWN_MS,
): boolean {
  if (lastNotifiedAtMs === undefined) return true
  return nowMs - lastNotifiedAtMs >= cooldownMs
}

export function resolveBotFeishuSessionDefaults(input: {
  bot: Pick<BotProfile, 'homeWorkspaceId' | 'channelId' | 'modelId'>
  feishuDefaultChannelId?: string
  feishuDefaultModelId?: string
  appChannelId?: string
  appModelId?: string
}): { workspaceId: string; channelId: string; modelId?: string } {
  return {
    workspaceId: input.bot.homeWorkspaceId,
    channelId: input.bot.channelId || input.feishuDefaultChannelId || input.appChannelId || '',
    modelId: input.bot.modelId || input.feishuDefaultModelId || input.appModelId || undefined,
  }
}

/** 绑定 Bot 的飞书应用不允许 /switch 切到非 Bot 专属工作区的会话 */
/** 绑定/解绑飞书应用的 botProfileId（纯函数，返回新数组；已绑其他 Bot 时拒绝覆盖） */
export function applyFeishuBotProfileBinding<T extends { id: string; botProfileId?: string }>(
  bots: readonly T[],
  feishuBotId: string,
  botProfileId: string | undefined,
): T[] {
  const target = bots.find((b) => b.id === feishuBotId)
  if (!target) throw new Error(`feishu_bot_not_found: 飞书应用配置不存在（${feishuBotId}）`)
  if (botProfileId && target.botProfileId && target.botProfileId !== botProfileId) {
    throw new Error('feishu_app_already_bound: 该飞书应用已绑定其他 Bot，请先解绑')
  }
  return bots.map((b) => {
    if (b.id !== feishuBotId) return b
    const next = { ...b }
    if (botProfileId) next.botProfileId = botProfileId
    else delete next.botProfileId
    return next
  })
}

/**
 * Bot 绑定群聊是否绕过「必须 @」门禁以尽快处理 pending 文本审批或控制命令。
 * 调用方在消息进入队列前仍需对未被 pending 消费的正常文本重新执行群 @ 门禁，避免漏网。
 */
export function shouldBypassGroupMentionForBotInteraction(input: {
  isBotBoundBridge: boolean
  chatType: string
  messageType: string
  quickText: string
  hasPendingForChat: boolean
}): boolean {
  if (!input.isBotBoundBridge || input.chatType !== 'group') return false
  if (input.messageType !== 'text') return false
  const t = input.quickText.trim()
  if (t.startsWith('/')) return true
  return input.hasPendingForChat
}

/** /list 与 /switch 共用的会话源列表：Bot 模式下仅含 Bot 专属工作区会话 */
export function getFeishuSwitchableSessions<T extends { workspaceId?: string }>(
  sessions: readonly T[],
  bot: { homeWorkspaceId: string } | undefined,
): T[] {
  return bot ? sessions.filter((s) => s.workspaceId === bot.homeWorkspaceId) : [...sessions]
}

/** 基于同一过滤源解析 /switch 的序号或 ID 前缀 */
export function resolveFeishuSwitchTarget<T extends { id: string; workspaceId?: string }>(
  sessions: readonly T[],
  bot: { homeWorkspaceId: string } | undefined,
  arg: string,
): T | undefined {
  const list = getFeishuSwitchableSessions(sessions, bot)
  const index = Number(arg)
  if (Number.isInteger(index) && index >= 1 && index <= list.length) return list[index - 1]
  return list.find((s) => s.id.startsWith(arg))
}

export function resolveFeishuSwitchModelId(input: {
  botBound: boolean
  botModelId?: string
  matchModelId?: string
  feishuDefaultModelId?: string
  appDefaultModelId?: string
}): string | undefined {
  if (input.botBound) {
    return input.botModelId || input.matchModelId || input.feishuDefaultModelId || input.appDefaultModelId || undefined
  }
  return input.feishuDefaultModelId || input.appDefaultModelId || undefined
}

export { filterRejectedUsersForBot } from '@proma/shared'

export function isFeishuSessionAllowedForBot(
  sessionWorkspaceId: string | undefined,
  botHomeWorkspaceId: string,
): boolean {
  return sessionWorkspaceId === botHomeWorkspaceId
}
