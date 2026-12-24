import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { PromaPermissionMode } from '@proma/shared'
import {
  createBotProfileManager,
  type BotProfileManagerDeps,
} from './bot-profile-manager'
import { isStarterBotSoul } from './bot-prompt-builder'
import { writeJsonFileAtomic } from './safe-file'
import { decideFeishuBotAdmission } from './feishu/bot-profile-routing'

interface FakeSession {
  id: string
  title: string
  workspaceId?: string
  channelId?: string
  modelId?: string
  botId?: string
  permissionMode?: PromaPermissionMode
  reasoningLevel?: string
  archived?: boolean
}

let tempDir = ''
let counter = 0

interface FakeWorkspace {
  id: string
  name: string
  slug: string
  botId?: string
  projectRootPath?: string
}

function makeHarness() {
  const workspaces = new Map<string, FakeWorkspace>()
  const sessions = new Map<string, FakeSession>()
  const calls = {
    setWorkspaceProjectRoot: [] as Array<{ id: string; projectRootPath: string | null }>,
    cleanupBotReferences: [] as string[],
    hardDeleteOrder: [] as string[],
    deletedWorkspaces: [] as string[],
    stoppedSessionIds: [] as string[],
    deletedSessionIds: [] as string[],
    renamedWorkspaces: [] as Array<{ id: string; botName: string }>,
    stopBeforeArchiveOrder: [] as string[],
  }

  const deps: BotProfileManagerDeps = {
    filePath: join(tempDir, 'bots.json'),
    workspaceRootResolver: (slug) => join(tempDir, 'agent-workspaces', slug),
    createWorkspace: async (input) => {
      // 模拟异步创建窗口，放大并发竞态出现概率
      await new Promise((r) => setTimeout(r, 5))
      const ws: FakeWorkspace = {
        id: `ws-${++counter}`,
        name: input.name,
        slug: input.slug,
        botId: input.botId,
        projectRootPath: input.projectRootPath,
      }
      workspaces.set(ws.id, ws)
      return ws
    },
    getWorkspace: (id) => workspaces.get(id),
    deleteWorkspace: (id) => {
      calls.deletedWorkspaces.push(id)
      calls.hardDeleteOrder.push('deleteWorkspace')
      workspaces.delete(id)
    },
    setWorkspaceProjectRoot: async (id, projectRootPath) => {
      calls.setWorkspaceProjectRoot.push({ id, projectRootPath })
      if (projectRootPath === 'D:/concurrent-external-write') {
        await new Promise((r) => setTimeout(r, 10))
        // 模拟 await 期间外部直接改了 bots.json（头像），测试 update 是否合并到最新快照
        const raw = JSON.parse(readFileSync(join(tempDir, 'bots.json'), 'utf-8'))
        raw.bots = raw.bots.map((b: { id: string }) => b.id === (idToBotId.get(id) ?? '')
          ? { ...b, avatar: { kind: 'initials', color: '#123456' } }
          : b)
        writeJsonFileAtomic(join(tempDir, 'bots.json'), raw)
      }
      const ws = workspaces.get(id)
      if (ws) {
        if (projectRootPath) ws.projectRootPath = projectRootPath
        else delete ws.projectRootPath
      }
    },
    getSession: (id) => sessions.get(id),
    createSession: (input) => {
      const s: FakeSession = { id: `s-${++counter}`, ...input }
      sessions.set(s.id, s)
      return s
    },
    updateSessionMeta: (id, updates) => {
      const s = sessions.get(id)
      if (s) {
        if (updates.archived === true) calls.stopBeforeArchiveOrder.push(`archive:${id}`)
        Object.assign(s, updates)
      }
    },
    listSessionsByBotId: (botId) => [...sessions.values()].filter((s) => s.botId === botId),
    stopSessionsByIds: async (ids) => {
      for (const id of ids) {
        calls.stoppedSessionIds.push(id)
        calls.stopBeforeArchiveOrder.push(`stop:${id}`)
      }
    },
    deleteSessionsByIds: async (ids) => {
      calls.hardDeleteOrder.push('deleteSessions')
      calls.deletedSessionIds.push(...ids)
      for (const id of ids) sessions.delete(id)
    },
    relocateForeignSessionsFromWorkspace: async (workspaceId, botId) => {
      calls.hardDeleteOrder.push('relocate')
      for (const s of sessions.values()) {
        if (s.workspaceId === workspaceId && s.botId !== botId) {
          s.workspaceId = 'ws-ordinary-safe'
        }
      }
    },
    cleanupBotReferences: (botId) => {
      calls.cleanupBotReferences.push(botId)
    },
    renameWorkspace: (id, botName) => {
      calls.renamedWorkspaces.push({ id, botName })
    },
  }

  // 给 setWorkspaceProjectRoot 查找 workspace -> bot 映射用
  const idToBotId = new Map<string, string>()
  const origCreateWorkspace = deps.createWorkspace
  deps.createWorkspace = async (input) => {
    const ws = await origCreateWorkspace(input)
    idToBotId.set(ws.id, input.botId)
    return ws
  }

  const manager = createBotProfileManager(deps)
  return { manager, deps, workspaces, sessions, calls }
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'locus-bots-test-'))
  counter = 0
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('BotProfile 持久化与创建', () => {
  test('Given 合法输入 When 创建 Bot Then 原子写入 bots.json、生成专属 bot 工作区与 SOUL 种子文件', async () => {
    const { manager, workspaces } = makeHarness()
    const bot = await manager.create({ name: '代码审查员', purpose: '审查 PR 并汇报风险', projectRootPath: 'D:/proj' })

    expect(bot.name).toBe('代码审查员')
    expect(bot.paused).toBe(false)
    expect(bot.members).toEqual([])
    expect(bot.avatar).toEqual({ kind: 'preset', presetId: 'brand' })

    const onDisk = JSON.parse(readFileSync(join(tempDir, 'bots.json'), 'utf-8'))
    expect(onDisk.version).toBe(1)
    expect(onDisk.bots).toHaveLength(1)
    expect(onDisk.bots[0].id).toBe(bot.id)
    expect(onDisk.bots[0].homeWorkspaceId).toBe(bot.homeWorkspaceId)

    const wsSlug = workspaces.get(bot.homeWorkspaceId)!.slug
    expect(wsSlug.startsWith('bot-')).toBe(true)
    const soulPath = join(tempDir, 'agent-workspaces', wsSlug, 'SOUL.md')
    const soulContent = manager.getSoul(bot.id).content
    expect(existsSync(soulPath)).toBe(true)
    expect(isStarterBotSoul(soulContent)).toBe(true)
    expect(soulContent).toContain('审查 PR 并汇报风险')
    expect(manager.getSoul(bot.id).isStarter).toBe(true)
  })

  test('Given 重名或非法名称 When 创建 Bot Then 抛错误码且不产生孤立 profile 记录', async () => {
    const { manager, workspaces } = makeHarness()
    await manager.create({ name: 'Scout' })
    expect(manager.create({ name: 'scout' })).rejects.toThrow('bot_name_taken')
    await expect(manager.create({ name: '坏\n名字' })).rejects.toThrow('bot_name_invalid')
    expect(manager.list()).toHaveLength(1)
    expect(workspaces.size).toBe(1)
  })

  test('Given 并发同时创建同名 Bot When Promise.allSettled Then 仅一个成功且不残留重复工作区', async () => {
    const { manager, workspaces } = makeHarness()
    const results = await Promise.allSettled([
      manager.create({ name: '并发角色' }),
      manager.create({ name: '并发角色' }),
      manager.create({ name: '并发角色' }),
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(2)
    expect(manager.list()).toHaveLength(1)
    expect(workspaces.size).toBe(1)
  })

  test('Given bots.json 中字段缺失或类型错误及未知 version When 读取 Then 归一化为安全结构不崩溃', async () => {
    const { manager } = makeHarness()
    const raw = {
      version: 99,
      bots: [
        { id: 'p-partial', name: '缺字段', homeWorkspaceId: 'ws-x' },
        { id: 'p-types', name: '坏类型', purpose: 123, paused: 'yes', avatar: { kind: 'unknown' }, members: 'bad', homeWorkspaceId: 'ws-y', createdAt: 'x' },
        { bad: true },
        null,
      ],
    }
    writeFileSync(manager ? join(tempDir, 'bots.json') : '', JSON.stringify(raw), 'utf-8')
    const list = manager.list()
    expect(list).toHaveLength(2)
    const partial = manager.getById('p-partial')!
    expect(partial.purpose).toBe('')
    expect(partial.paused).toBe(false)
    expect(partial.members).toEqual([])
    expect(partial.avatar.kind).toBe('preset')
    expect(typeof partial.createdAt).toBe('number')
    // 准入检查绝不因 members 缺失抛 TypeError
    expect(decideFeishuBotAdmission({
      feishuBotConfigId: 'fs-a',
      boundBotProfileId: 'p-partial',
      bot: partial,
      senderOpenId: 'ou_x',
    }).action).toBe('reject')

    const typed = manager.getById('p-types')!
    expect(typed.paused).toBe(false)
    expect(typed.purpose).toBe('')
    expect(typed.members).toEqual([])
    expect(typed.avatar).toEqual({ kind: 'preset', presetId: 'brand' })
  })

  test('Given 已持久化的 Bot When 新建管理器实例读取同一 bots.json Then 数据完整恢复（重启保留）', async () => {
    const first = makeHarness()
    const bot = await first.manager.create({ name: '飞书值班员', purpose: '值守', channelId: 'ch1', modelId: 'm1' })
    first.manager.saveSoul(bot.id, '# 飞书值班员\n\n只汇报关键告警。', first.manager.getSoul(bot.id).content)

    const second = createBotProfileManager(first.deps)
    const loaded = second.getById(bot.id)
    expect(loaded?.name).toBe('飞书值班员')
    expect(second.getSoul(bot.id).content).toContain('只汇报关键告警')
    expect(second.getSoul(bot.id).isStarter).toBe(false)
  })

  test('Given 项目路径重绑与清除与重命名 When update Then 调用工作区重绑、清空与重命名同步接口', async () => {
    const { manager, calls } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    await manager.update({ id: bot.id, projectRootPath: 'D:/repo' })
    expect(calls.setWorkspaceProjectRoot.at(-1)).toEqual({ id: bot.homeWorkspaceId, projectRootPath: 'D:/repo' })
    await manager.update({ id: bot.id, projectRootPath: null })
    expect(calls.setWorkspaceProjectRoot.at(-1)).toEqual({ id: bot.homeWorkspaceId, projectRootPath: null })
    await manager.update({ id: bot.id, name: '小研改名' })
    expect(calls.renamedWorkspaces.at(-1)).toEqual({ id: bot.homeWorkspaceId, botName: '小研改名' })
    await manager.update({ id: bot.id, purpose: '新职责' })
    expect(manager.getById(bot.id)?.purpose).toBe('新职责')
    expect(calls.renamedWorkspaces).toHaveLength(1)
  })
})

describe('SOUL 编辑与头像', () => {
  test('Given 已校验缩放后的头像 PNG 字节 When 保存头像 Then 原子落盘并更新档案为 image 类型', async () => {
    const { manager, workspaces } = makeHarness()
    const bot = await manager.create({ name: '头像测试' })
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
    const updated = await manager.saveAvatarPng(bot.id, png)
    expect(updated.avatar).toEqual({ kind: 'image', imageFile: 'avatar.png' })
    const wsSlug = workspaces.get(bot.homeWorkspaceId)!.slug
    const expectedPath = join(tempDir, 'agent-workspaces', wsSlug, 'avatar.png')
    expect(manager.getAvatarFilePath(bot.id)).toBe(expectedPath)
    expect(existsSync(expectedPath)).toBe(true)
    expect(manager.getById(bot.id)?.avatar.kind).toBe('image')
  })

  test('Given 外部已改动 SOUL When 携带过期 expectedContent 保存 Then 拒绝覆盖；内容一致则成功', async () => {
    const { manager } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    const initial = manager.getSoul(bot.id).content
    manager.saveSoul(bot.id, '# 小研\n\nAgent 刚更新', initial)
    expect(() => manager.saveSoul(bot.id, '# 小研\n\n用户旧草稿', initial)).toThrow('bot_soul_conflict')
    expect(manager.getSoul(bot.id).content).toContain('Agent 刚更新')
  })
})

describe('Home Chat 与主题会话', () => {
  test('Given 首次进入 Home When ensureHomeChat Then 创建归属 Bot 的会话并写入默认模型权限；再次调用复用', async () => {
    const { manager, sessions } = makeHarness()
    const bot = await manager.create({
      name: '小研', channelId: 'ch-b', modelId: 'm-b', permissionMode: 'plan', reasoningLevel: 'high',
    })
    const first = await manager.ensureHomeChat(bot.id)
    const second = await manager.ensureHomeChat(bot.id)
    expect(first.sessionId).toBe(second.sessionId)
    expect(manager.getById(bot.id)?.homeSessionId).toBe(first.sessionId)

    const s = sessions.get(first.sessionId)!
    expect(s.workspaceId).toBe(bot.homeWorkspaceId)
    expect(s.channelId).toBe('ch-b')
    expect(s.modelId).toBe('m-b')
    expect(s.botId).toBe(bot.id)
    expect(s.permissionMode).toBe('plan')
    expect(s.reasoningLevel).toBe('high')
  })

  test('Given 并发多次调用 ensureHomeChat When Promise.all Then 只创建一个 Home 会话且全部返回同一 ID', async () => {
    const { manager, sessions } = makeHarness()
    const bot = await manager.create({ name: '并发Home' })
    const results = await Promise.all([
      manager.ensureHomeChat(bot.id),
      manager.ensureHomeChat(bot.id),
      manager.ensureHomeChat(bot.id),
      manager.ensureHomeChat(bot.id),
      manager.ensureHomeChat(bot.id),
    ])
    const ids = new Set(results.map((r) => r.sessionId))
    expect(ids.size).toBe(1)
    expect(sessions.size).toBe(1)
  })

  test('Given Home 会话已被用户删除 When ensureHomeChat Then 自动重建新会话并更新指针', async () => {
    const { manager, sessions } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    const first = await manager.ensureHomeChat(bot.id)
    sessions.delete(first.sessionId)
    const second = await manager.ensureHomeChat(bot.id)
    expect(second.sessionId).not.toBe(first.sessionId)
    expect(manager.getById(bot.id)?.homeSessionId).toBe(second.sessionId)
  })

  test('Given 创建主题会话 When createChat Then 会话带同一 botId 与工作区但不覆盖 homeSessionId', async () => {
    const { manager, sessions } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    await manager.ensureHomeChat(bot.id)
    const chat = await manager.createChat(bot.id, '排查线上问题')
    expect(chat.sessionId).not.toBe(bot.homeSessionId)
    expect(manager.getById(bot.id)?.homeSessionId).not.toBe(chat.sessionId)
    expect(sessions.get(chat.sessionId)?.botId).toBe(bot.id)
  })
})

describe('删除 Bot 与外部用户拒绝记录', () => {
  test('Given 默认删除正在跑的 Bot When delete Then 先 stop 全部 botId 会话再归档，保留目录且不碰同目录普通会话', async () => {
    const { manager, sessions, calls, workspaces } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    const { sessionId } = await manager.ensureHomeChat(bot.id)
    // 同目录下混入一个无 botId 的会话，验证只按 botId 处理
    const otherSession = { id: 's-ordinary', title: '普通会话', workspaceId: bot.homeWorkspaceId }
    sessions.set(otherSession.id, otherSession)

    await manager.delete(bot.id)
    expect(manager.getById(bot.id)).toBeUndefined()
    expect(sessions.get(sessionId)?.archived).toBe(true)
    expect(calls.stoppedSessionIds).toEqual([sessionId])
    const stopIdx = calls.stopBeforeArchiveOrder.indexOf(`stop:${sessionId}`)
    const archiveIdx = calls.stopBeforeArchiveOrder.indexOf(`archive:${sessionId}`)
    expect(stopIdx).toBeGreaterThanOrEqual(0)
    expect(archiveIdx).toBeGreaterThan(stopIdx)
    expect(sessions.get(otherSession.id)?.archived).not.toBe(true)
    expect(calls.deletedWorkspaces).toEqual([])
    expect(workspaces.has(bot.homeWorkspaceId)).toBe(true)
    expect(calls.cleanupBotReferences).toEqual([bot.id])
  })

  test('Given 请求彻底删除工作目录但目录 slug 或 botId 不匹配 When delete Then 拒绝越界或错归属', async () => {
    const { manager, workspaces } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    workspaces.get(bot.homeWorkspaceId)!.slug = '../escape'
    await expect(manager.delete(bot.id, { deleteWorkspaceFiles: true })).rejects.toThrow('bot_workspace_unsafe')

    const ws = workspaces.get(bot.homeWorkspaceId)!
    ws.slug = 'bot-safe1234'
    ws.botId = 'some-other-bot-id'
    await expect(manager.delete(bot.id, { deleteWorkspaceFiles: true })).rejects.toThrow('bot_workspace_unsafe')
  })

  test('Given 请求彻底删除合法 Bot 目录且工作区内混入非 botId 会话 When delete Then 先把外部会话迁走再按 botId 删会话删目录', async () => {
    const { manager, sessions, workspaces, calls } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    const { sessionId } = await manager.ensureHomeChat(bot.id)
    sessions.set('s-nonbot-same-ws', { id: 's-nonbot-same-ws', title: '同目录非Bot会话', workspaceId: bot.homeWorkspaceId })

    await manager.delete(bot.id, { deleteWorkspaceFiles: true })
    expect(calls.deletedSessionIds).toEqual([sessionId])
    expect(sessions.get('s-nonbot-same-ws')?.workspaceId).toBe('ws-ordinary-safe')
    expect(calls.deletedWorkspaces).toEqual([bot.homeWorkspaceId])
    expect(calls.hardDeleteOrder.indexOf('relocate')).toBeLessThan(calls.hardDeleteOrder.indexOf('deleteWorkspace'))
    expect(calls.hardDeleteOrder.indexOf('deleteSessions')).toBeLessThan(calls.hardDeleteOrder.indexOf('deleteWorkspace'))
    expect(workspaces.has(bot.homeWorkspaceId)).toBe(false)
  })

  test('Given 并发执行 update(projectRootPath) 与 saveAvatarPng / recordRejectedExternalUser When Promise.all Then 不丢头像或拒绝记录', async () => {
    const { manager } = makeHarness()
    const bot = await manager.create({ name: '并发合并' })
    const png = Uint8Array.from([137, 80, 78, 71])

    await Promise.all([
      manager.update({ id: bot.id, purpose: '并发期间改职责', projectRootPath: 'D:/concurrent-dir' }),
      manager.saveAvatarPng(bot.id, png),
      manager.recordRejectedExternalUser({
        source: 'feishu', externalUserId: 'ou_conc', displayName: '并发用户', botProfileId: bot.id,
      }),
    ])

    const finalBot = manager.getById(bot.id)!
    expect(finalBot.purpose).toBe('并发期间改职责')
    expect(finalBot.avatar.kind).toBe('image')
    const rejected = manager.listRejectedExternalUsers()
    expect(rejected.some((r) => r.externalUserId === 'ou_conc' && r.botProfileId === bot.id)).toBe(true)
  })

  test('Given update 在 projectRootPath await 期间 bots.json 被外部改过头像 When await 返回 Then 基于最新快照合并 patch 不覆盖外部头像', async () => {
    const { manager } = makeHarness()
    const bot = await manager.create({ name: '外部并发' })
    await manager.update({ id: bot.id, purpose: '更新目的并换目录', projectRootPath: 'D:/concurrent-external-write' })

    const finalBot = manager.getById(bot.id)!
    expect(finalBot.purpose).toBe('更新目的并换目录')
    expect(finalBot.avatar).toEqual({ kind: 'initials', color: '#123456' })
  })

  test('Given 同一个被拒飞书用户连续被拒绝 When 记录拒绝 Then 去重合并计数并按 botProfileId 区分归属、一键加白幂等', async () => {
    const { manager } = makeHarness()
    const bot = await manager.create({ name: '待加白' })
    await manager.recordRejectedExternalUser({
      source: 'feishu', externalUserId: 'ou_abc', displayName: '张三', feishuBotId: 'fs-a', feishuBotName: '飞书小研', botProfileId: bot.id,
    })
    await manager.recordRejectedExternalUser({
      source: 'feishu', externalUserId: 'ou_abc', displayName: '张三（研发）', feishuBotId: 'fs-a', botProfileId: bot.id,
    })
    const list = manager.listRejectedExternalUsers()
    expect(list).toHaveLength(1)
    expect(list[0]?.rejectCount).toBe(2)
    expect(list[0]?.botProfileId).toBe(bot.id)
    expect(list[0]?.displayName).toBe('张三（研发）')

    expect(await manager.addMemberFromRejected('profile-x', list[0]!)).toBeNull()

    const m = await manager.addMemberFromRejected(bot.id, list[0]!)
    expect(m?.externalUserId).toBe('ou_abc')
    expect(m?.source).toBe('feishu')
    expect(m?.externalWorkspaceId).toBe('fs-a')
    expect(manager.getById(bot.id)?.members).toHaveLength(1)
    await manager.addMemberFromRejected(bot.id, list[0]!)
    expect(manager.getById(bot.id)?.members).toHaveLength(1)
    expect(manager.listRejectedExternalUsers()).toHaveLength(0)
  })
})
