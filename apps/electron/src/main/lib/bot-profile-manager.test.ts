import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { PromaPermissionMode } from '@proma/shared'
import {
  createBotProfileManager,
  type BotProfileManagerDeps,
} from './bot-profile-manager'
import { isStarterBotSoul } from './bot-prompt-builder'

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
    deletedWorkspaces: [] as string[],
    deletedWorkspaceSessions: [] as string[],
  }

  const deps: BotProfileManagerDeps = {
    filePath: join(tempDir, 'bots.json'),
    workspaceRootResolver: (slug) => join(tempDir, 'agent-workspaces', slug),
    createWorkspace: async (input) => {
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
      workspaces.delete(id)
    },
    setWorkspaceProjectRoot: async (id, projectRootPath) => {
      calls.setWorkspaceProjectRoot.push({ id, projectRootPath })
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
      if (s) Object.assign(s, updates)
    },
    listSessionsByBotId: (botId) => [...sessions.values()].filter((s) => s.botId === botId),
    deleteSessionsInWorkspace: (workspaceId) => {
      calls.deletedWorkspaceSessions.push(workspaceId)
      for (const [id, s] of sessions) if (s.workspaceId === workspaceId) sessions.delete(id)
    },
    cleanupBotReferences: (botId) => {
      calls.cleanupBotReferences.push(botId)
    },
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

  test('Given 已持久化的 Bot When 新建管理器实例读取同一 bots.json Then 数据完整恢复（重启保留）', async () => {
    const first = makeHarness()
    const bot = await first.manager.create({ name: '飞书值班员', purpose: '值守', channelId: 'ch1', modelId: 'm1' })
    await first.manager.saveSoul(bot.id, '# 飞书值班员\n\n只汇报关键告警。', first.manager.getSoul(bot.id).content)

    const second = createBotProfileManager(first.deps)
    const loaded = second.getById(bot.id)
    expect(loaded?.name).toBe('飞书值班员')
    expect(second.getSoul(bot.id).content).toContain('只汇报关键告警')
    expect(second.getSoul(bot.id).isStarter).toBe(false)
  })

  test('Given 项目路径重绑与清除 When update Then 调用工作区重绑或清空接口', async () => {
    const { manager, calls } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    await manager.update({ id: bot.id, projectRootPath: 'D:/repo' })
    expect(calls.setWorkspaceProjectRoot.at(-1)).toEqual({ id: bot.homeWorkspaceId, projectRootPath: 'D:/repo' })
    await manager.update({ id: bot.id, projectRootPath: null })
    expect(calls.setWorkspaceProjectRoot.at(-1)).toEqual({ id: bot.homeWorkspaceId, projectRootPath: null })
    await manager.update({ id: bot.id, purpose: '新职责' })
    expect(manager.getById(bot.id)?.purpose).toBe('新职责')
  })
})

describe('SOUL 编辑乐观锁', () => {
  test('Given 已校验缩放后的头像 PNG 字节 When 保存头像 Then 原子落盘并更新档案为 image 类型', async () => {
    const { manager, workspaces } = makeHarness()
    const bot = await manager.create({ name: '头像测试' })
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
    const updated = manager.saveAvatarPng(bot.id, png)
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
  test('Given 删除 Bot 默认保留目录 When delete Then 归档其会话、清理飞书绑定/定时引用并移除档案，不删工作区', async () => {
    const { manager, sessions, calls, workspaces } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    const { sessionId } = await manager.ensureHomeChat(bot.id)
    await manager.delete(bot.id)
    expect(manager.getById(bot.id)).toBeUndefined()
    expect(sessions.get(sessionId)?.archived).toBe(true)
    expect(calls.deletedWorkspaces).toEqual([])
    expect(workspaces.has(bot.homeWorkspaceId)).toBe(true)
    expect(calls.cleanupBotReferences).toEqual([bot.id])
  })

  test('Given 请求同时删除工作目录但目录 slug 不安全 When delete Then 拒绝路径越界；合法 bot- slug 才删除', async () => {
    const { manager, workspaces, calls } = makeHarness()
    const bot = await manager.create({ name: '小研' })
    workspaces.get(bot.homeWorkspaceId)!.slug = '../escape'
    await expect(manager.delete(bot.id, { deleteWorkspaceFiles: true })).rejects.toThrow('bot_workspace_unsafe')

    workspaces.get(bot.homeWorkspaceId)!.slug = 'bot-safe1234'
    await manager.delete(bot.id, { deleteWorkspaceFiles: true })
    expect(calls.deletedWorkspaces).toEqual([bot.homeWorkspaceId])
    expect(calls.deletedWorkspaceSessions).toEqual([bot.homeWorkspaceId])
  })

  test('Given 同一个被拒飞书用户连续被拒绝 When 记录拒绝 Then 去重合并计数并支持一键转为白名单成员', () => {
    const { manager } = makeHarness()
    manager.recordRejectedExternalUser({
      source: 'feishu', externalUserId: 'ou_abc', displayName: '张三', feishuBotId: 'fs-a', feishuBotName: '飞书小研',
    })
    manager.recordRejectedExternalUser({
      source: 'feishu', externalUserId: 'ou_abc', displayName: '张三（研发）', feishuBotId: 'fs-a',
    })
    const list = manager.listRejectedExternalUsers()
    expect(list).toHaveLength(1)
    expect(list[0]?.rejectCount).toBe(2)
    expect(list[0]?.displayName).toBe('张三（研发）')

    const member = manager.addMemberFromRejected('profile-x', list[0]!)
    expect(member).toBeNull() // profile-x 不存在

    return manager.create({ name: '待加白' }).then(async (bot) => {
      const m = manager.addMemberFromRejected(bot.id, list[0]!)
      expect(m?.externalUserId).toBe('ou_abc')
      expect(m?.source).toBe('feishu')
      expect(m?.externalWorkspaceId).toBe('fs-a')
      expect(manager.getById(bot.id)?.members).toHaveLength(1)
      // 重复加白幂等
      manager.addMemberFromRejected(bot.id, list[0]!)
      expect(manager.getById(bot.id)?.members).toHaveLength(1)
      expect(manager.listRejectedExternalUsers()).toHaveLength(0)
    })
  })
})
