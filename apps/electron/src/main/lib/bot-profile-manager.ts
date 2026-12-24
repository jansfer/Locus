/**
 * BotProfile 管理器（纯 Node + 依赖注入，便于单元测试隔离运行）。
 *
 * 持久化：单一事实源 bots.json，经 safe-file.ts 原子写；
 * Home 目录复用专属 AgentWorkspace（目录下含 SOUL.md 与现有 memory/）。
 * 生产环境接线见 bot-service.ts（此处不直接 import Electron 或 agent-service，避免测试启动 Electron）。
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  BOT_SOUL_MAX_CHARS,
  PROMA_PERMISSION_MODES,
  validateBotName,
  validateBotPurpose,
} from '@proma/shared'
import type {
  AgentThinkingLevel,
  BotAvatar,
  BotMember,
  BotProfile,
  CreateBotInput,
  PromaPermissionMode,
  RejectedExternalUser,
  UpdateBotInput,
} from '@proma/shared'
import { writeJsonFileAtomic, writeTextFileAtomic, readJsonFileSafe } from './safe-file'
import { buildStarterBotSoul, isStarterBotSoul } from './bot-prompt-builder'

export interface BotWorkspacePort {
  id: string
  name: string
  slug: string
  botId?: string
  projectRootPath?: string
}

export interface BotSessionPort {
  id: string
  workspaceId?: string
}

export interface BotSessionMetaPatch {
  botId?: string
  permissionMode?: PromaPermissionMode
  reasoningLevel?: AgentThinkingLevel
  archived?: boolean
}

export interface BotProfileManagerDeps {
  /** bots.json 文件绝对路径 */
  filePath: string
  /** 按 workspace.slug 解析其磁盘根目录 */
  workspaceRootResolver: (slug: string) => string
  createWorkspace: (input: {
    name: string
    slug: string
    botId: string
    projectRootPath?: string
  }) => Promise<BotWorkspacePort>
  getWorkspace: (id: string) => BotWorkspacePort | undefined
  deleteWorkspace: (id: string) => void
  setWorkspaceProjectRoot: (id: string, projectRootPath: string | null) => Promise<void>
  getSession: (id: string) => BotSessionPort | undefined
  createSession: (input: {
    title: string
    channelId?: string
    workspaceId: string
    modelId?: string
  }) => BotSessionPort
  updateSessionMeta: (id: string, updates: BotSessionMetaPatch) => void
  listSessionsByBotId: (botId: string) => BotSessionPort[]
  /** 彻底删除 Bot 工作目录时清理该目录下的会话 */
  deleteSessionsInWorkspace?: (workspaceId: string) => Promise<void> | void
  /** 删除 Bot 后清理飞书绑定与暂停其定时任务 */
  cleanupBotReferences?: (botId: string) => Promise<void> | void
  now?: () => number
}

interface BotsFileData {
  version: 1
  bots: BotProfile[]
  recentRejectedUsers: RejectedExternalUser[]
}

const AVATAR_PRESET_DEFAULT: BotAvatar = { kind: 'preset', presetId: 'brand' }
const REJECTED_USER_MAX = 50

export function createBotProfileManager(deps: BotProfileManagerDeps) {
  const now = () => deps.now?.() ?? Date.now()

  function readFileData(): BotsFileData {
    const raw = readJsonFileSafe<Partial<BotsFileData>>(deps.filePath)
    if (!raw || !Array.isArray(raw.bots)) {
      return { version: 1, bots: [], recentRejectedUsers: [] }
    }
    const bots = raw.bots.filter(isValidStoredBot)
    const rejected = Array.isArray(raw.recentRejectedUsers)
      ? raw.recentRejectedUsers.filter(isValidRejectedUser)
      : []
    return { version: 1, bots, recentRejectedUsers: rejected }
  }

  function writeFileData(data: BotsFileData): void {
    mkdirSync(dirname(deps.filePath), { recursive: true })
    writeJsonFileAtomic(deps.filePath, data)
  }

  function requireBot(botId: string): BotProfile {
    const bot = readFileData().bots.find((b) => b.id === botId)
    if (!bot) throw new Error(`bot_not_found: Bot 不存在（${botId}）`)
    return bot
  }

  function resolveWorkspaceOrThrow(bot: BotProfile): BotWorkspacePort {
    const ws = deps.getWorkspace(bot.homeWorkspaceId)
    if (!ws) throw new Error(`bot_workspace_missing: Bot 的专属工作区不可用（${bot.homeWorkspaceId}）`)
    return ws
  }

  function soulFilePath(ws: BotWorkspacePort): string {
    return join(deps.workspaceRootResolver(ws.slug), 'SOUL.md')
  }

  function readSoulForWorkspace(ws: BotWorkspacePort): string {
    const p = soulFilePath(ws)
    return existsSync(p) ? readFileSync(p, 'utf-8') : ''
  }

  function createSessionForBot(bot: BotProfile, title: string): BotSessionPort {
    const session = deps.createSession({
      title,
      channelId: bot.channelId,
      workspaceId: bot.homeWorkspaceId,
      modelId: bot.modelId,
    })
    deps.updateSessionMeta(session.id, {
      botId: bot.id,
      ...(bot.permissionMode ? { permissionMode: bot.permissionMode } : {}),
      ...(bot.reasoningLevel ? { reasoningLevel: bot.reasoningLevel } : {}),
    })
    return session
  }

  return {
    list(): BotProfile[] {
      return readFileData().bots
        .map((b) => ({ ...b }))
        .sort((a, b) => (a.sidebarOrder ?? 0) - (b.sidebarOrder ?? 0) || a.createdAt - b.createdAt)
    },

    getById(botId: string): BotProfile | undefined {
      const found = readFileData().bots.find((b) => b.id === botId)
      return found ? { ...found } : undefined
    },

    async create(input: CreateBotInput): Promise<BotProfile> {
      const data = readFileData()
      const name = validateBotName(input.name, data.bots)
      const purpose = validateBotPurpose(input.purpose)
      if (input.permissionMode && !PROMA_PERMISSION_MODES.includes(input.permissionMode)) {
        throw new Error('bot_permission_invalid: 不支持的权限模式')
      }

      const id = randomUUID()
      const slug = `bot-${randomBytes(4).toString('hex')}`
      const timestamp = now()
      const profile: BotProfile = {
        id,
        name,
        purpose,
        avatar: input.avatar ? { ...input.avatar } : { ...AVATAR_PRESET_DEFAULT },
        paused: false,
        homeWorkspaceId: '',
        ...(input.channelId ? { channelId: input.channelId } : {}),
        ...(input.modelId ? { modelId: input.modelId } : {}),
        ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
        members: sanitizeMembers(input.members),
        ...(input.templateId ? { templateId: input.templateId } : {}),
        createdAt: timestamp,
        updatedAt: timestamp,
      }

      let createdWs: BotWorkspacePort | undefined
      try {
        createdWs = await deps.createWorkspace({
          name: `${name}（Bot）`,
          slug,
          botId: id,
          projectRootPath: input.projectRootPath,
        })
        profile.homeWorkspaceId = createdWs.id

        const rootDir = deps.workspaceRootResolver(createdWs.slug)
        mkdirSync(rootDir, { recursive: true })
        const soulPath = soulFilePath(createdWs)
        if (!existsSync(soulPath)) {
          writeTextFileAtomic(soulPath, input.soul?.trim() ? input.soul : buildStarterBotSoul(name, purpose))
        }

        data.bots.push(profile)
        writeFileData(data)
      } catch (error) {
        if (createdWs) {
          try { deps.deleteWorkspace(createdWs.id) } catch { /* 回滚失败仅残留空目录 */ }
        }
        throw error
      }

      return { ...profile }
    },

    async update(input: UpdateBotInput): Promise<BotProfile> {
      const data = readFileData()
      const idx = data.bots.findIndex((b) => b.id === input.id)
      if (idx === -1) throw new Error(`bot_not_found: Bot 不存在（${input.id}）`)
      const current = data.bots[idx]!

      const next: BotProfile = { ...current, updatedAt: now() }
      if (input.name !== undefined) {
        next.name = validateBotName(input.name, data.bots, current.id)
      }
      if (input.purpose !== undefined) next.purpose = validateBotPurpose(input.purpose)
      if (input.avatar !== undefined) next.avatar = { ...input.avatar }
      if (input.paused !== undefined) next.paused = Boolean(input.paused)
      if (input.channelId !== undefined) next.channelId = input.channelId || undefined
      if (input.modelId !== undefined) next.modelId = input.modelId || undefined
      if (input.reasoningLevel !== undefined) next.reasoningLevel = input.reasoningLevel
      if (input.permissionMode !== undefined) {
        if (!PROMA_PERMISSION_MODES.includes(input.permissionMode)) throw new Error('bot_permission_invalid: 不支持的权限模式')
        next.permissionMode = input.permissionMode
      }
      if (input.members !== undefined) next.members = sanitizeMembers(input.members)
      if (input.sidebarOrder !== undefined) next.sidebarOrder = Math.max(0, Math.floor(input.sidebarOrder))

      if (input.projectRootPath !== undefined) {
        await deps.setWorkspaceProjectRoot(current.homeWorkspaceId, input.projectRootPath || null)
      }

      data.bots[idx] = next
      writeFileData(data)
      return { ...next }
    },

    async delete(botId: string, options?: { deleteWorkspaceFiles?: boolean }): Promise<void> {
      const data = readFileData()
      const idx = data.bots.findIndex((b) => b.id === botId)
      if (idx === -1) throw new Error(`bot_not_found: Bot 不存在（${botId}）`)
      const target = data.bots[idx]!

      if (options?.deleteWorkspaceFiles) {
        const ws = deps.getWorkspace(target.homeWorkspaceId)
        if (ws) assertSafeBotWorkspace(ws)
      }

      if (options?.deleteWorkspaceFiles) {
        const ws = deps.getWorkspace(target.homeWorkspaceId)
        if (ws) {
          await deps.deleteSessionsInWorkspace?.(ws.id)
          deps.deleteWorkspace(ws.id)
        }
      } else {
        for (const s of deps.listSessionsByBotId(botId)) {
          deps.updateSessionMeta(s.id, { archived: true })
        }
      }

      data.bots.splice(idx, 1)
      writeFileData(data)
      await deps.cleanupBotReferences?.(botId)
    },

    async ensureHomeChat(botId: string): Promise<{ sessionId: string }> {
      const data = readFileData()
      const idx = data.bots.findIndex((b) => b.id === botId)
      if (idx === -1) throw new Error(`bot_not_found: Bot 不存在（${botId}）`)
      const bot = data.bots[idx]!

      if (bot.homeSessionId && deps.getSession(bot.homeSessionId)) {
        return { sessionId: bot.homeSessionId }
      }
      const session = createSessionForBot(bot, `Home · ${bot.name}`)
      const updated: BotProfile = { ...bot, homeSessionId: session.id, updatedAt: now() }
      data.bots[idx] = updated
      writeFileData(data)
      return { sessionId: session.id }
    },

    async createChat(botId: string, title?: string): Promise<{ sessionId: string }> {
      const bot = requireBot(botId)
      const session = createSessionForBot(bot, title?.trim() || `${bot.name} 的对话`)
      return { sessionId: session.id }
    },

    getSoul(botId: string): { content: string; isStarter: boolean } {
      const bot = requireBot(botId)
      const ws = resolveWorkspaceOrThrow(bot)
      const content = readSoulForWorkspace(ws)
      return { content, isStarter: isStarterBotSoul(content) }
    },

    saveSoul(botId: string, content: string, expectedContent?: string): void {
      if (typeof content !== 'string' || content.length > BOT_SOUL_MAX_CHARS) {
        throw new Error(`bot_soul_too_long: SOUL.md 不能超过 ${BOT_SOUL_MAX_CHARS} 字符`)
      }
      const bot = requireBot(botId)
      const ws = resolveWorkspaceOrThrow(bot)
      const current = readSoulForWorkspace(ws)
      if (expectedContent !== undefined && current !== expectedContent) {
        throw new Error('bot_soul_conflict: SOUL.md 已被其他会话修改，请刷新后再保存')
      }
      writeTextFileAtomic(soulFilePath(ws), content)
    },

    /** 保存已由上层缩放校验后的 PNG 头像字节，并更新档案头像字段 */
    saveAvatarPng(botId: string, pngBytes: Uint8Array): BotProfile {
      const data = readFileData()
      const idx = data.bots.findIndex((b) => b.id === botId)
      if (idx === -1) throw new Error(`bot_not_found: Bot 不存在（${botId}）`)
      const bot = data.bots[idx]!
      const ws = resolveWorkspaceOrThrow(bot)
      const rootDir = deps.workspaceRootResolver(ws.slug)
      mkdirSync(rootDir, { recursive: true })
      const target = join(rootDir, 'avatar.png')
      const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
      writeFileSync(tmp, pngBytes)
      renameSync(tmp, target)
      const updated: BotProfile = {
        ...bot,
        avatar: { kind: 'image', imageFile: 'avatar.png' },
        updatedAt: now(),
      }
      data.bots[idx] = updated
      writeFileData(data)
      return { ...updated }
    },

    /** 读取头像 PNG 文件的绝对路径（renderer 不可直接指定路径，防任意文件读取） */
    getAvatarFilePath(botId: string): string | undefined {
      const bot = requireBot(botId)
      if (bot.avatar.kind !== 'image') return undefined
      const ws = deps.getWorkspace(bot.homeWorkspaceId)
      if (!ws) return undefined
      const p = join(deps.workspaceRootResolver(ws.slug), 'avatar.png')
      return existsSync(p) ? p : undefined
    },

    recordRejectedExternalUser(input: {
      source: 'feishu' | 'slack'
      externalUserId: string
      displayName?: string
      feishuBotId?: string
      feishuBotName?: string
    }): void {
      if (!input.externalUserId || input.externalUserId === 'unknown') return
      const data = readFileData()
      const nowMs = now()
      const existingIdx = data.recentRejectedUsers.findIndex(
        (u) => u.source === input.source && u.externalUserId === input.externalUserId && u.feishuBotId === input.feishuBotId,
      )
      let list = [...data.recentRejectedUsers]
      if (existingIdx >= 0) {
        const prev = list[existingIdx]!
        list.splice(existingIdx, 1)
        list.unshift({
          ...prev,
          ...(input.displayName ? { displayName: input.displayName } : {}),
          ...(input.feishuBotName ? { feishuBotName: input.feishuBotName } : {}),
          lastRejectedAt: nowMs,
          rejectCount: prev.rejectCount + 1,
        })
      } else {
        list.unshift({
          source: input.source,
          externalUserId: input.externalUserId,
          ...(input.displayName ? { displayName: input.displayName } : {}),
          ...(input.feishuBotId ? { feishuBotId: input.feishuBotId } : {}),
          ...(input.feishuBotName ? { feishuBotName: input.feishuBotName } : {}),
          lastRejectedAt: nowMs,
          rejectCount: 1,
        })
      }
      data.recentRejectedUsers = list.slice(0, REJECTED_USER_MAX)
      writeFileData(data)
    },

    listRejectedExternalUsers(): RejectedExternalUser[] {
      return [...readFileData().recentRejectedUsers].sort((a, b) => b.lastRejectedAt - a.lastRejectedAt)
    },

    addMemberFromRejected(botId: string, entry: RejectedExternalUser): BotMember | null {
      const data = readFileData()
      const idx = data.bots.findIndex((b) => b.id === botId)
      if (idx === -1) return null
      const bot = data.bots[idx]!
      const candidate: BotMember = {
        source: entry.source,
        externalUserId: entry.externalUserId,
        ...(entry.displayName ? { displayName: entry.displayName } : {}),
        ...(entry.feishuBotId ? { externalWorkspaceId: entry.feishuBotId } : {}),
      }
      const members = sanitizeMembers([...bot.members, candidate])
      const updated: BotProfile = { ...bot, members, updatedAt: now() }
      data.bots[idx] = updated
      data.recentRejectedUsers = data.recentRejectedUsers.filter(
        (u) => !(u.source === entry.source && u.externalUserId === entry.externalUserId && u.feishuBotId === entry.feishuBotId),
      )
      writeFileData(data)
      return candidate
    },

    /** 记录 Bot 的文件路径与所在目录，供渲染层「在文件夹中显示」使用 */
    getHomePaths(botId: string): { soulPath: string; memoryDir: string; workspaceSlug: string } {
      const bot = requireBot(botId)
      const ws = resolveWorkspaceOrThrow(bot)
      return {
        soulPath: soulFilePath(ws),
        memoryDir: join(deps.workspaceRootResolver(ws.slug), 'memory'),
        workspaceSlug: ws.slug,
      }
    },
  }
}

export type BotProfileManager = ReturnType<typeof createBotProfileManager>

function assertSafeBotWorkspace(ws: BotWorkspacePort): void {
  if (!ws.botId || !ws.slug.startsWith('bot-')) {
    throw new Error('bot_workspace_unsafe: 工作区不属于当前 Bot 或目录标识不合法')
  }
  const base = basename(resolve(ws.slug))
  if (base !== ws.slug || ws.slug === '..' || ws.slug.includes('/') || ws.slug.includes('\\')) {
    throw new Error('bot_workspace_unsafe: 拒绝删除非预期的目录路径')
  }
}

function sanitizeMembers(members: BotMember[] | undefined): BotMember[] {
  if (!Array.isArray(members)) return []
  const seen = new Set<string>()
  const out: BotMember[] = []
  for (const m of members) {
    if (!m || (m.source !== 'feishu' && m.source !== 'slack')) continue
    if (typeof m.externalUserId !== 'string' || !m.externalUserId.trim()) continue
    const key = `${m.source}:${m.externalWorkspaceId ?? ''}:${m.externalUserId.trim()}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      source: m.source,
      externalUserId: m.externalUserId.trim(),
      ...(typeof m.displayName === 'string' && m.displayName.trim() ? { displayName: m.displayName.trim() } : {}),
      ...(typeof m.externalWorkspaceId === 'string' && m.externalWorkspaceId ? { externalWorkspaceId: m.externalWorkspaceId } : {}),
    })
  }
  return out
}

function isValidStoredBot(value: unknown): value is BotProfile {
  if (!value || typeof value !== 'object') return false
  const b = value as Partial<BotProfile>
  return typeof b.id === 'string' && typeof b.name === 'string' && typeof b.homeWorkspaceId === 'string'
}

function isValidRejectedUser(value: unknown): value is RejectedExternalUser {
  if (!value || typeof value !== 'object') return false
  const r = value as Partial<RejectedExternalUser>
  return (r.source === 'feishu' || r.source === 'slack') && typeof r.externalUserId === 'string' && typeof r.lastRejectedAt === 'number'
}
