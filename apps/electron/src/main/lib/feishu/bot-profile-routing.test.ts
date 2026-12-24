import { describe, expect, test } from 'bun:test'
import type { BotProfile } from '@proma/shared'
import {
  FEISHU_REJECTION_NOTICE_COOLDOWN_MS,
  applyFeishuBotProfileBinding,
  decideFeishuBotAdmission,
  isFeishuSessionAllowedForBot,
  resolveBotFeishuSessionDefaults,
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
