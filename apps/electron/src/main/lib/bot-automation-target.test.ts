import { describe, expect, test } from 'bun:test'
import type { Automation } from '@proma/shared'
import {
  applyAutomationBotFields,
  buildAutomationSessionMetaPatch,
  canReuseAutomationSessionForBot,
  resolveAutomationBotCreateDefaults,
  resolveAutomationBotRunTarget,
  resolveAutomationBotUpdateFields,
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

  test('Given 创建或保存绑定 Bot 的 Automation When 传入其他工作区 Then 强制锁定 Bot homeWorkspaceId，普通任务不受影响', () => {
    expect(resolveAutomationBotCreateDefaults(
      { botId: 'p1', workspaceId: undefined, channelId: undefined },
      { homeWorkspaceId: 'ws-bot', channelId: 'ch-bot', paused: false },
    )).toEqual({ botId: 'p1', workspaceId: 'ws-bot', channelId: 'ch-bot' })

    // 即使前端或调用方传了别的 workspaceId，Bot 任务也强制使用 Bot 专属工作区
    expect(resolveAutomationBotCreateDefaults(
      { botId: 'p1', workspaceId: 'ws-custom', channelId: 'ch-custom' },
      { homeWorkspaceId: 'ws-bot', channelId: 'ch-bot', paused: false },
    )).toEqual({ botId: 'p1', workspaceId: 'ws-bot', channelId: 'ch-custom' })

    expect(resolveAutomationBotCreateDefaults(
      { workspaceId: undefined, channelId: 'ch' },
      undefined,
    )).toEqual({ workspaceId: undefined, channelId: 'ch' })
  })

  test('Given Automation 切换 botId 或工作区 When applyAutomationBotFields Then botId 改变清空 lastSessionId', () => {
    const target = {
      id: 'a1', botId: 'p1', workspaceId: 'ws-bot', lastSessionId: 's-1',
    } as Automation
    applyAutomationBotFields(target, { botId: 'p2' })
    expect(target.botId).toBe('p2')
    expect(target.lastSessionId).toBeUndefined()

    target.lastSessionId = 's-2'
    applyAutomationBotFields(target, { botId: 'p2' })
    expect(target.lastSessionId).toBe('s-2') // 相同 botId 不清空

    applyAutomationBotFields(target, { botId: '' })
    expect(target.botId).toBeUndefined()
    expect(target.lastSessionId).toBeUndefined()
  })

  test('Given Automation UPDATE 拼装 Bot 字段 When 未传或显式传 channelId Then 正确回退 Bot 默认渠道并强制锁定工作区', () => {
    const bot = { homeWorkspaceId: 'ws-bot', channelId: 'ch-bot-default', paused: false }
    // 已存在的 Bot 任务省略 botId 与 channelId：保留 botId，锁定工作区，渠道回退到 bot.channelId 而非 existing.channelId
    expect(resolveAutomationBotUpdateFields({
      inputBotId: undefined,
      existingBotId: 'p1',
      inputWorkspaceId: 'ws-should-be-ignored',
      inputChannelId: undefined,
      existingChannelId: 'ch-old-custom',
      bot,
    })).toEqual({ botId: 'p1', workspaceId: 'ws-bot', channelId: 'ch-bot-default' })

    // 表单显式传了用户新选的 channelId：采用显式值
    expect(resolveAutomationBotUpdateFields({
      inputBotId: undefined,
      existingBotId: 'p1',
      inputWorkspaceId: 'ws-bot',
      inputChannelId: 'ch-explicit',
      existingChannelId: 'ch-old-custom',
      bot,
    })).toEqual({ botId: 'p1', workspaceId: 'ws-bot', channelId: 'ch-explicit' })

    // 切换到另一个 Bot：用新 Bot 的默认渠道
    expect(resolveAutomationBotUpdateFields({
      inputBotId: 'p2',
      existingBotId: 'p1',
      inputWorkspaceId: undefined,
      inputChannelId: undefined,
      existingChannelId: 'ch-old',
      bot: { homeWorkspaceId: 'ws-bot2', channelId: 'ch-bot2', paused: false },
    })).toEqual({ botId: 'p2', workspaceId: 'ws-bot2', channelId: 'ch-bot2' })

    // 显式清除 botId（''）：解除 Bot 归属
    const cleared = resolveAutomationBotUpdateFields({
      inputBotId: '',
      existingBotId: 'p1',
      inputWorkspaceId: 'ws-ordinary',
      inputChannelId: 'ch-user',
      existingChannelId: 'ch-old',
      bot: undefined,
    })
    expect(cleared.botId).toBeUndefined()
    expect(cleared.workspaceId).toBe('ws-ordinary')
    expect(cleared.channelId).toBe('ch-user')
  })

  test('Given 调度器新建 Automation 会话 When 生成元数据补丁 Then Bot 任务带 botId 普通任务不带', () => {
    expect(buildAutomationSessionMetaPatch('a1', 'p1')).toEqual({ sourceAutomationId: 'a1', botId: 'p1' })
    expect(buildAutomationSessionMetaPatch('a1')).toEqual({ sourceAutomationId: 'a1' })
  })

  test('Given 复用 Automation 上次会话 When 校验 Bot 归属 Then 仅同 Bot 会话可复用', () => {
    expect(canReuseAutomationSessionForBot('p1', 'p1', true)).toBe(true)
    expect(canReuseAutomationSessionForBot('p2', 'p1', true)).toBe(false)
    expect(canReuseAutomationSessionForBot(undefined, 'p1', true)).toBe(false)
    expect(canReuseAutomationSessionForBot(undefined, undefined, true)).toBe(true)
    expect(canReuseAutomationSessionForBot('p1', 'p1', false)).toBe(false)
  })
})
