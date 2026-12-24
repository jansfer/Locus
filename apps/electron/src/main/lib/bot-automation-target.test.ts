import { describe, expect, test } from 'bun:test'
import {
  canReuseAutomationSessionForBot,
  resolveAutomationBotCreateDefaults,
  resolveAutomationBotRunTarget,
} from './bot-automation-target'

describe('Automation 绑定 Bot 的运行目标解析', () => {
  test('Given Automation 绑定的 Bot 不存在或已暂停 When 解析运行目标 Then 返回跳过原因', () => {
    expect(resolveAutomationBotRunTarget({
      botId: 'p1', bot: undefined, channelId: 'ch', workspaceId: 'ws',
    })).toEqual({ skip: true, reason: '所属 Bot 已删除' })
    expect(resolveAutomationBotRunTarget({
      botId: 'p1',
      bot: { homeWorkspaceId: 'ws-bot', paused: true },
      channelId: 'ch',
      workspaceId: 'ws',
    })).toEqual({ skip: true, reason: '所属 Bot 已暂停' })
  })

  test('Given Automation 绑定的 Bot 正常 When 解析运行目标 Then 使用 Bot homeWorkspaceId 与渠道模型回退', () => {
    expect(resolveAutomationBotRunTarget({
      botId: 'p1',
      bot: { homeWorkspaceId: 'ws-bot', channelId: 'ch-bot', modelId: 'model-bot', paused: false },
      channelId: 'ch-auto',
      modelId: 'model-auto',
      workspaceId: 'ws-auto',
    })).toEqual({
      skip: false,
      botId: 'p1',
      workspaceId: 'ws-bot',
      channelId: 'ch-bot',
      modelId: 'model-bot',
    })

    expect(resolveAutomationBotRunTarget({
      botId: 'p1',
      bot: { homeWorkspaceId: 'ws-bot', paused: false },
      channelId: 'ch-auto',
      modelId: 'model-auto',
      workspaceId: 'ws-auto',
    })).toEqual({
      skip: false,
      botId: 'p1',
      workspaceId: 'ws-bot',
      channelId: 'ch-auto',
      modelId: 'model-auto',
    })
  })

  test('Given 未绑定 Bot 的 Automation When 解析运行目标 Then 原样返回配置', () => {
    expect(resolveAutomationBotRunTarget({
      channelId: 'ch', modelId: 'm', workspaceId: 'ws',
    })).toEqual({ skip: false, workspaceId: 'ws', channelId: 'ch', modelId: 'm' })
  })

  test('Given 创建绑定 Bot 的 Automation When 未显式指定项目或渠道 Then 自动补齐 Bot 工作区与默认渠道', () => {
    expect(resolveAutomationBotCreateDefaults(
      { botId: 'p1', workspaceId: undefined, channelId: undefined },
      { homeWorkspaceId: 'ws-bot', channelId: 'ch-bot', paused: false },
    )).toEqual({ botId: 'p1', workspaceId: 'ws-bot', channelId: 'ch-bot' })

    expect(resolveAutomationBotCreateDefaults(
      { botId: 'p1', workspaceId: 'ws-custom', channelId: 'ch-custom' },
      { homeWorkspaceId: 'ws-bot', channelId: 'ch-bot', paused: false },
    )).toEqual({ botId: 'p1', workspaceId: 'ws-custom', channelId: 'ch-custom' })

    expect(resolveAutomationBotCreateDefaults(
      { workspaceId: undefined, channelId: 'ch' },
      undefined,
    )).toEqual({ workspaceId: undefined, channelId: 'ch' })
  })

  test('Given 复用 Automation 上次会话 When 校验 Bot 归属 Then 仅同 Bot 会话可复用', () => {
    expect(canReuseAutomationSessionForBot('p1', 'p1', true)).toBe(true)
    expect(canReuseAutomationSessionForBot('p2', 'p1', true)).toBe(false)
    expect(canReuseAutomationSessionForBot(undefined, 'p1', true)).toBe(false)
    expect(canReuseAutomationSessionForBot(undefined, undefined, true)).toBe(true)
    expect(canReuseAutomationSessionForBot('p1', 'p1', false)).toBe(false)
  })
})
