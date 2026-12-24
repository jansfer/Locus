/**
 * Locus Bot（数字伙伴 / BotProfile）类型定义与 IPC 通道常量。
 *
 * 注意命名边界：Locus 设置里原有的「机器人」指飞书/Slack/钉钉/微信 IM 应用连接；
 * 这里的 BotProfile 指有 SOUL.md 人格、跨会话记忆、专属工作区与 Home Chat 的长期角色。
 */

import type { AgentThinkingLevel, PromaPermissionMode } from './agent'

/** Bot 头像：Locus 预设品牌图 / 底色首字 / 工作区内已保存的图片文件 */
export interface BotAvatar {
  kind: 'preset' | 'initials' | 'image'
  /** kind === 'preset' 时的预设标识 */
  presetId?: 'brand' | 'black' | 'transparent' | 'white'
  /** kind === 'initials' 时的底色 hex */
  color?: string
  /** kind === 'image' 时的受控文件名（固定 avatar.png） */
  imageFile?: string
}

/** 外部渠道「Who can ask」白名单成员 */
export interface BotMember {
  /** 来源平台：feishu（MVP 实现），预留 slack */
  source: 'feishu' | 'slack'
  /** 外部用户稳定 ID（飞书为 open_id） */
  externalUserId: string
  displayName?: string
  /** 外部应用/工作区作用域：飞书存内部 FeishuBotConfig.id（因 open_id 按应用隔离） */
  externalWorkspaceId?: string
}

/** Bot 主记录（持久化到 ~/.proma/bots.json） */
export interface BotProfile {
  id: string
  name: string
  purpose: string
  avatar: BotAvatar
  /** 暂停时拒绝定时任务和外部渠道新唤醒，已有聊天保留 */
  paused: boolean
  /** 专属 AgentWorkspace.id */
  homeWorkspaceId: string
  /** Home Chat 会话 ID，首次进入时惰性创建 */
  homeSessionId?: string
  channelId?: string
  modelId?: string
  reasoningLevel?: AgentThinkingLevel
  permissionMode?: PromaPermissionMode
  members: BotMember[]
  templateId?: string
  sidebarOrder?: number
  createdAt: number
  updatedAt: number
}

export interface CreateBotInput {
  name: string
  purpose?: string
  avatar?: BotAvatar
  channelId?: string
  modelId?: string
  reasoningLevel?: AgentThinkingLevel
  permissionMode?: PromaPermissionMode
  /** 可选绑定已有本地项目根目录 */
  projectRootPath?: string
  templateId?: string
  soul?: string
  members?: BotMember[]
}

export interface UpdateBotInput {
  id: string
  name?: string
  purpose?: string
  avatar?: BotAvatar
  paused?: boolean
  channelId?: string
  modelId?: string
  reasoningLevel?: AgentThinkingLevel
  permissionMode?: PromaPermissionMode
  members?: BotMember[]
  sidebarOrder?: number
  /** string=重绑项目根目录；null=清除绑定回到托管目录；undefined=不修改 */
  projectRootPath?: string | null
}

/** 最近在外部渠道被白名单拒绝的用户记录（用于一键加白） */
export interface RejectedExternalUser {
  source: 'feishu' | 'slack'
  externalUserId: string
  displayName?: string
  /** 对应的飞书应用内部配置 ID（FeishuBotConfig.id） */
  feishuBotId?: string
  feishuBotName?: string
  /** 产生拒绝时飞书应用绑定的 Locus BotProfile.id（用于按当前 Bot 过滤展示） */
  botProfileId?: string
  lastRejectedAt: number
  rejectCount: number
}

export const BOT_NAME_MAX_LENGTH = 64
export const BOT_PURPOSE_MAX_LENGTH = 500
export const BOT_SOUL_MAX_CHARS = 32_000
export const BOT_MEMORY_INJECT_MAX_LINES = 120
export const BOT_MEMORY_INJECT_MAX_CHARS = 12_000

/** 校验并归一化 Bot 名称；失败抛出以稳定错误码开头的 Error */
export function validateBotName(
  name: string,
  existingBots: readonly { id: string; name: string }[],
  excludeId?: string,
): string {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (!trimmed || trimmed.length > BOT_NAME_MAX_LENGTH || /\p{Cc}/u.test(trimmed)) {
    throw new Error('bot_name_invalid: Bot 名称需为 1-64 个字符且不能包含换行或控制字符')
  }
  const key = trimmed.toLocaleLowerCase()
  const taken = existingBots.some((b) => b.id !== excludeId && b.name.toLocaleLowerCase() === key)
  if (taken) {
    throw new Error('bot_name_taken: 已有同名的 Bot，请换一个名称')
  }
  return trimmed
}

/** 校验并归一化一句话职责 */
export function validateBotPurpose(purpose?: string): string {
  const trimmed = typeof purpose === 'string' ? purpose.trim() : ''
  if (trimmed.length > BOT_PURPOSE_MAX_LENGTH) {
    throw new Error('bot_purpose_too_long: 职责描述不能超过 500 字')
  }
  return trimmed
}

/** 按当前 Bot 过滤最近被拒用户：新记录优先按 botProfileId，旧记录按已绑定的 feishuBotId 兼容 */
export function filterRejectedUsersForBot<T extends { botProfileId?: string; feishuBotId?: string }>(
  users: readonly T[],
  botId: string,
  boundFeishuBotIds: readonly string[],
): T[] {
  return users.filter((u) => {
    if (u.botProfileId) return u.botProfileId === botId
    return Boolean(u.feishuBotId && boundFeishuBotIds.includes(u.feishuBotId))
  })
}

export const BOT_IPC_CHANNELS = {
  LIST: 'bot:list',
  CREATE: 'bot:create',
  UPDATE: 'bot:update',
  DELETE: 'bot:delete',
  GET_SOUL: 'bot:get-soul',
  SAVE_SOUL: 'bot:save-soul',
  ENSURE_HOME_CHAT: 'bot:ensure-home-chat',
  CREATE_CHAT: 'bot:create-chat',
  UPLOAD_AVATAR: 'bot:upload-avatar',
  AVATAR_DATA: 'bot:avatar-data',
  BIND_FEISHU_APP: 'bot:bind-feishu-app',
  LIST_REJECTED_USERS: 'bot:list-rejected-users',
  ADD_REJECTED_USER: 'bot:add-rejected-user',
  CHANGED: 'bot:changed',
} as const
