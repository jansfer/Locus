import { describe, expect, test } from 'bun:test'
import type { BotProfile } from '@proma/shared'
import {
  FEISHU_REJECTION_NOTICE_COOLDOWN_MS,
  applyFeishuBotProfileBinding,
  buildRejectionThrottleKey,
  decideFeishuBotAdmission,
  filterRejectedUsersForBot,
  getFeishuSwitchableSessions,
  isFeishuSessionAllowedForBot,
  resolveBotFeishuSessionDefaults,
  resolveFeishuSwitchModelId,
  resolveFeishuSwitchTarget,
  shouldBypassGroupMentionForBotInteraction,
  shouldSendFeishuRejectionNotice,
} from './bot-profile-routing'

function makeBot(overrides: Partial<BotProfile> = {}): BotProfile {
  return {
    id: 'profile-1',
    name: '小研',
    purpose: '研发助手',
    avatar: { kind: 'preset', presetId: 'brand' },
    paused: false,
    homeWorkspaceId: 'ws-bot-1',
    channelId: 'ch-bot',
    modelId: 'model-bot',
    members: [
      { source: 'feishu', externalUserId: 'ou_owner', displayName: '主人', externalWorkspaceId: 'fs-app-a' },
      { source: 'feishu', externalUserId: 'ou_guest' },
    ],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('飞书 Bot 群门禁与切换/拦截辅助规则', () => {
  test('Given 群消息未 @ When 计算是否因审批或命令旁路 mention 门禁 Then 仅 Bot 模式的 pending 文本或斜杠命令旁路', () => {
    // 普通非 Bot 桥接绝不旁路
    expect(shouldBypassGroupMentionForBotInteraction({
      isBotBoundBridge: false, chatType: 'group', messageType: 'text', quickText: '/stop', hasPendingForChat: false,
    })).toBe(false)
    // Bot 模式 + 无 pending + 普通文本（未 @）→ 不旁路
    expect(shouldBypassGroupMentionForBotInteraction({
      isBotBoundBridge: true, chatType: 'group', messageType: 'text', quickText: '同意', hasPendingForChat: false,
    })).toBe(false)
    // Bot 模式 + pending + 回复文本 → 旁路进入 pending 处理
    expect(shouldBypassGroupMentionForBotInteraction({
      isBotBoundBridge: true, chatType: 'group', messageType: 'text', quickText: '同意', hasPendingForChat: true,
    })).toBe(true)
    // Bot 模式 + /stop（无论是否有 pending）→ 旁路保证能停止挂起 run
    expect(shouldBypassGroupMentionForBotInteraction({
      isBotBoundBridge: true, chatType: 'group', messageType: 'text', quickText: '/stop', hasPendingForChat: false,
    })).toBe(true)
    expect(shouldBypassGroupMentionForBotInteraction({
      isBotBoundBridge: true, chatType: 'group', messageType: 'text', quickText: '/approve', hasPendingForChat: true,
    })).toBe(true)
    // 图片消息不旁路
    expect(shouldBypassGroupMentionForBotInteraction({
      isBotBoundBridge: true, chatType: 'group', messageType: 'image', quickText: '', hasPendingForChat: true,
    })).toBe(false)
  })

  test('Given /list 与 /switch 会话源 When Bot 绑定 Then 使用同一过滤列表使序号一致，且仅同 Bot 内匹配', () => {
    const all = [
      { id: 's-ordinary-1', workspaceId: 'ws-ordinary' },
      { id: 's-bot-1', workspaceId: 'ws-bot' },
      { id: 's-ordinary-2', workspaceId: 'ws-ordinary' },
      { id: 's-bot-2', workspaceId: 'ws-bot' },
    ]
    const bot = { id: 'p1', homeWorkspaceId: 'ws-bot' }
    const list = getFeishuSwitchableSessions(all, bot)
    expect(list.map((s) => s.id)).toEqual(['s-bot-1', 's-bot-2'])
    expect(resolveFeishuSwitchTarget(all, bot, '1')?.id).toBe('s-bot-1')
    expect(resolveFeishuSwitchTarget(all, bot, '2')?.id).toBe('s-bot-2')
    expect(resolveFeishuSwitchTarget(all, bot, '3')).toBeUndefined()
    expect(resolveFeishuSwitchTarget(all, bot, 's-bot-2')?.id).toBe('s-bot-2')
    // 未绑定 Bot 时保持全量列表
    expect(getFeishuSwitchableSessions(all, undefined)).toHaveLength(4)
    expect(resolveFeishuSwitchTarget(all, undefined, '1')?.id).toBe('s-ordinary-1')
  })

  test('Given 切换会话时解析模型与拒绝用户归属 When Bot 绑定 Then 优先 bot.modelId 且被拒记录按 botProfileId 过滤', () => {
    expect(resolveFeishuSwitchModelId({
      botBound: true, botModelId: 'bot-m', matchModelId: 'match-m', feishuDefaultModelId: 'fs-m', appDefaultModelId: 'app-m',
    })).toBe('bot-m')
    expect(resolveFeishuSwitchModelId({
      botBound: true, matchModelId: 'match-m', feishuDefaultModelId: 'fs-m', appDefaultModelId: 'app-m',
    })).toBe('match-m')
    expect(resolveFeishuSwitchModelId({
      botBound: false, botModelId: 'bot-m', matchModelId: 'match-m', feishuDefaultModelId: 'fs-m', appDefaultModelId: 'app-m',
    })).toBe('fs-m')

    const users = [
      { source: 'feishu' as const, externalUserId: 'ou_1', lastRejectedAt: 2, rejectCount: 1, botProfileId: 'p1' },
      { source: 'feishu' as const, externalUserId: 'ou_2', lastRejectedAt: 3, rejectCount: 1, botProfileId: 'p2', feishuBotId: 'fs-shared' },
      { source: 'feishu' as const, externalUserId: 'ou_legacy', lastRejectedAt: 1, rejectCount: 1, feishuBotId: 'fs-shared' },
      { source: 'feishu' as const, externalUserId: 'ou_otherapp', lastRejectedAt: 1, rejectCount: 1, feishuBotId: 'fs-other' },
    ]
    // bot p1 当前绑定 fs-shared；ou_2 已明确归属 p2 所以不应出现在 p1 列表，legacy 按 feishuBotId 兼容显示
    const filtered = filterRejectedUsersForBot(users, 'p1', ['fs-shared'])
    expect(filtered.map((u) => u.externalUserId)).toEqual(['ou_1', 'ou_legacy'])
  })
})

describe('飞书应用绑定 BotProfile 的准入判定', () => {
  test('Given 未绑定 botProfileId When 判定准入 Then 返回 legacy 走原有飞书流程', () => {
    const d = decideFeishuBotAdmission({
      feishuBotConfigId: 'fs-app-a',
      senderOpenId: 'ou_anyone',
    })
    expect(d).toEqual({ action: 'legacy' })
  })

  test('Given 白名单用户（指定飞书应用） When 判定准入 Then 允许', () => {
    const d = decideFeishuBotAdmission({
      feishuBotConfigId: 'fs-app-a',
      boundBotProfileId: 'profile-1',
      bot: makeBot(),
      senderOpenId: 'ou_owner',
    })
    expect(d).toEqual({ action: 'allow' })
  })

  test('Given 白名单成员限定了别的飞书应用（open_id 跨应用不同） When 用错应用判定 Then 拒绝', () => {
    const d = decideFeishuBotAdmission({
      feishuBotConfigId: 'fs-app-b',
      boundBotProfileId: 'profile-1',
      bot: makeBot(),
      senderOpenId: 'ou_owner',
    })
    expect(d).toEqual({ action: 'reject', reason: 'not-allowed' })
  })

  test('Given 非白名单成员在已有绑定会话中发言 When 判定准入 Then 依然拒绝且不建会话', () => {
    const d = decideFeishuBotAdmission({
      feishuBotConfigId: 'fs-app-a',
      boundBotProfileId: 'profile-1',
      bot: makeBot(),
      senderOpenId: 'ou_stranger',
    })
    expect(d).toEqual({ action: 'reject', reason: 'not-allowed' })
  })

  test('Given Bot 已暂停或已删除 When 白名单成员呼叫 Then 分别返回 bot-paused / bot-missing', () => {
    expect(decideFeishuBotAdmission({
      feishuBotConfigId: 'fs-app-a',
      boundBotProfileId: 'profile-1',
      bot: makeBot({ paused: true }),
      senderOpenId: 'ou_owner',
    })).toEqual({ action: 'reject', reason: 'bot-paused' })

    expect(decideFeishuBotAdmission({
      feishuBotConfigId: 'fs-app-a',
      boundBotProfileId: 'profile-1',
      bot: undefined,
      senderOpenId: 'ou_owner',
    })).toEqual({ action: 'reject', reason: 'bot-missing' })
  })

  test('Given senderOpenId 缺失或 unknown When 判定 Then 拒绝', () => {
    for (const id of ['', 'unknown']) {
      expect(decideFeishuBotAdmission({
        feishuBotConfigId: 'fs-app-a',
        boundBotProfileId: 'profile-1',
        bot: makeBot({ members: [{ source: 'feishu', externalUserId: 'unknown' }] }),
        senderOpenId: id,
      }).action).toBe('reject')
    }
  })

  test('Given 静默记录与拒绝通知冷却 key When 生成键 Then 二者前缀独立互不占用冷却窗口', () => {
    const noticeKey = buildRejectionThrottleKey('notice', 'c1', 'ou_x', 'p1')
    const recordKey = buildRejectionThrottleKey('record', 'c1', 'ou_x', 'p1')
    expect(noticeKey).not.toBe(recordKey)
    expect(noticeKey.startsWith('notice:')).toBe(true)
    expect(recordKey.startsWith('record:')).toBe(true)
  })

  test('Given 拒绝通知冷却窗口 When 计算是否发送提示 Then 冷却期内不重复刷屏', () => {
    const now = 1_000_000
    expect(shouldSendFeishuRejectionNotice(undefined, now)).toBe(true)
    expect(shouldSendFeishuRejectionNotice(now - 1000, now)).toBe(false)
    expect(shouldSendFeishuRejectionNotice(now - FEISHU_REJECTION_NOTICE_COOLDOWN_MS, now)).toBe(true)
  })

  test('Given 飞书应用已绑定 Bot When 绑定/解绑与常规配置更新 Then 绑定字段处理正确且不清空其他配置', () => {
    const bots: Array<{
      id: string
      name: string
      enabled: boolean
      appId: string
      appSecret: string
      defaultWorkspaceId?: string
      botProfileId?: string
    }> = [
      { id: 'fs-a', name: 'A', enabled: true, appId: 'cli_a', appSecret: 'enc', defaultWorkspaceId: 'ws-1' },
      { id: 'fs-b', name: 'B', enabled: true, appId: 'cli_b', appSecret: 'enc2' },
    ]
    const bound = applyFeishuBotProfileBinding(bots, 'fs-a', 'profile-1')
    expect(bound[0]?.botProfileId).toBe('profile-1')
    expect(bound[0]?.defaultWorkspaceId).toBe('ws-1')
    expect(bound[1]?.botProfileId).toBeUndefined()
    expect(bots[0]).not.toHaveProperty('botProfileId') // 不改原数组

    // 绑定到另一个 Bot 拒绝
    expect(() => applyFeishuBotProfileBinding(bound, 'fs-a', 'profile-2')).toThrow('feishu_app_already_bound')

    const unbound = applyFeishuBotProfileBinding(bound, 'fs-a', undefined)
    expect(unbound[0]?.botProfileId).toBeUndefined()
    expect(unbound[0]?.appSecret).toBe('enc')
  })

  test('Given Bot 默认会话路由与 /switch 切换 When 解析目标 Then 强制 Bot 工作区与 Bot 渠道模型回退链', () => {
    const resolved = resolveBotFeishuSessionDefaults({
      bot: makeBot({ channelId: undefined, modelId: undefined }),
      feishuDefaultChannelId: 'ch-fs',
      feishuDefaultModelId: 'model-fs',
      appChannelId: 'ch-app',
      appModelId: 'model-app',
    })
    expect(resolved).toEqual({ workspaceId: 'ws-bot-1', channelId: 'ch-fs', modelId: 'model-fs' })

    expect(isFeishuSessionAllowedForBot('ws-bot-1', 'ws-bot-1')).toBe(true)
    expect(isFeishuSessionAllowedForBot('ws-other', 'ws-bot-1')).toBe(false)
    expect(isFeishuSessionAllowedForBot(undefined, 'ws-bot-1')).toBe(false)
  })
})
