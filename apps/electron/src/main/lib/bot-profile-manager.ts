/**
 * BotProfile 管理器（纯 Node + 依赖注入，便于单元测试隔离运行）。
 *
 * 持久化：单一事实源 bots.json，经 safe-file.ts 原子写；
 * Home 目录复用专属 AgentWorkspace（目录下含 SOUL.md 与现有 memory/）。
 * 所有异步写操作通过单一 Promise 串行队列互斥，防止并发 create 重名和 ensureHomeChat 双会话。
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
  botId?: string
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
  /** 归档前停止运行（不带删除墓碑，保留会话可恢复），由上层 await drain 完成 */
  stopSessionsByIds?: (sessionIds: readonly string[]) => Promise<void>
  /** 彻底删除会话（走标准墓碑 + 清理管线） */
  deleteSessionsByIds?: (sessionIds: readonly string[]) => Promise<void>
  /** 彻底删除 Bot 目录前，把工作区内不属于该 botId 的会话迁移到普通工作区 */
  relocateForeignSessionsFromWorkspace?: (workspaceId: string, botId: string) => Promise<void>
  /** 删除 Bot 后清理飞书绑定、暂停定时任务与修正全局默认工作区 */
  cleanupBotReferences?: (botId: string, homeWorkspaceId?: string) => Promise<void> | void
  /** 重命名 Bot 后同步专属 AgentWorkspace 显示名（best-effort） */
  renameWorkspace?: (workspaceId: string, botName: string) => Promise<void> | void
  now?: () => number
}

interface BotsFileData {
  version: number
  bots: BotProfile[]
  recentRejectedUsers: RejectedExternalUser[]
}

const BOTS_FILE_VERSION = 1
const AVATAR_PRESET_DEFAULT: BotAvatar = { kind: 'preset', presetId: 'brand' }
const PRESET_IDS = new Set(['brand', 'black', 'transparent', 'white'])
const REJECTED_USER_MAX = 50

export function createBotProfileManager(deps: BotProfileManagerDeps) {
  const now = () => deps.now?.() ?? Date.now()
  let mutationTail: Promise<void> = Promise.resolve()

  /** 非重入 Promise 串行队列：内部方法只调用无锁私有 helper，避免自锁 */
  function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = mutationTail.then(fn, fn)
    mutationTail = run.then(() => undefined, () => undefined)
    return run
  }

  function readFileData(): BotsFileData {
    const raw = readJsonFileSafe<Partial<BotsFileData>>(deps.filePath)
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.bots)) {
      return { version: BOTS_FILE_VERSION, bots: [], recentRejectedUsers: [] }
    }
    const version = typeof raw.version === 'number' && Number.isFinite(raw.version) && raw.version >= BOTS_FILE_VERSION
      ? raw.version
      : BOTS_FILE_VERSION
    const bots: BotProfile[] = []
    for (const entry of raw.bots) {
      const normalized = normalizeStoredBot(entry, now())
      if (normalized) bots.push(normalized)
    }
    const rejected = Array.isArray(raw.recentRejectedUsers)
      ? raw.recentRejectedUsers.filter(isValidRejectedUser)
      : []
    return { version, bots, recentRejectedUsers: rejected }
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
        .map((b) => ({ ...b, members: [...b.members] }))
        .sort((a, b) => (a.sidebarOrder ?? 0) - (b.sidebarOrder ?? 0) || a.createdAt - b.createdAt)
    },

    getById(botId: string): BotProfile | undefined {
      const found = readFileData().bots.find((b) => b.id === botId)
      return found ? { ...found, members: [...found.members] } : undefined
    },

    create(input: CreateBotInput): Promise<BotProfile> {
      return runExclusive(async () => {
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
          avatar: input.avatar ? normalizeAvatar(input.avatar) : { ...AVATAR_PRESET_DEFAULT },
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

          // 在持有互斥锁期间重新读取最新索引再追加写回
          const fresh = readFileData()
          const recheckName = validateBotName(profile.name, fresh.bots)
          profile.name = recheckName
          fresh.bots.push(profile)
          writeFileData(fresh)
        } catch (error) {
          if (createdWs) {
            try { deps.deleteWorkspace(createdWs.id) } catch { /* 回滚失败仅残留空目录 */ }
          }
          throw error
        }

        return { ...profile }
      })
    },

    update(input: UpdateBotInput): Promise<BotProfile> {
      return runExclusive(async () => {
        // 前置校验参数合法性（失败在改工作区目录前快速拒绝）
        const initial = readFileData()
        const target = initial.bots.find((b) => b.id === input.id)
        if (!target) throw new Error(`bot_not_found: Bot 不存在（${input.id}）`)
        applyBotUpdatePatch(target, input, initial.bots, now())

        if (input.projectRootPath !== undefined) {
          await deps.setWorkspaceProjectRoot(target.homeWorkspaceId, input.projectRootPath || null)
        }

        // await 之后重新读取最新快照并只合并本次 patch 字段，绝不回写旧快照覆盖并发头像/成员变更
        const data = readFileData()
        const idx = data.bots.findIndex((b) => b.id === input.id)
        if (idx === -1) throw new Error(`bot_not_found: Bot 不存在（${input.id}）`)
        const prevName = data.bots[idx]!.name
        const next = applyBotUpdatePatch(data.bots[idx]!, input, data.bots, now())
        data.bots[idx] = next
        writeFileData(data)

        if (next.name !== prevName) {
          try {
            await deps.renameWorkspace?.(next.homeWorkspaceId, next.name)
          } catch (err) {
            console.warn(`[Bot 管理] 同步专属工作区显示名失败（不影响 Bot 名称）：${next.name}`, err)
          }
        }
        return { ...next, members: [...next.members] }
      })
    },

    delete(botId: string, options?: { deleteWorkspaceFiles?: boolean }): Promise<void> {
      return runExclusive(async () => {
        const data = readFileData()
        const idx = data.bots.findIndex((b) => b.id === botId)
        if (idx === -1) throw new Error(`bot_not_found: Bot 不存在（${botId}）`)
        const target = data.bots[idx]!

        // 严格按 botId 归属收集会话，不碰同工作区里无 botId 的普通会话
        const botSessionIds = [...new Set(
          deps.listSessionsByBotId(botId).filter((s) => s.botId === botId).map((s) => s.id),
        )]

        if (options?.deleteWorkspaceFiles) {
          const ws = deps.getWorkspace(target.homeWorkspaceId)
          if (ws) assertSafeBotWorkspace(ws, botId)
          // 先迁出工作区内不属于该 botId 的会话，再按 botId 删会话并删除工作区目录，保证不留悬空引用
          if (ws) await deps.relocateForeignSessionsFromWorkspace?.(ws.id, botId)
          await deps.deleteSessionsByIds?.(botSessionIds)
          if (ws) deps.deleteWorkspace(ws.id)
        } else {
          // 默认删除保留归档：先停止并等待运行收束（不写墓碑），再归档会话
          await deps.stopSessionsByIds?.(botSessionIds)
          for (const id of botSessionIds) {
            deps.updateSessionMeta(id, { archived: true })
          }
        }

        const fresh = readFileData()
        const freshIdx = fresh.bots.findIndex((b) => b.id === botId)
        if (freshIdx >= 0) fresh.bots.splice(freshIdx, 1)
        fresh.recentRejectedUsers = fresh.recentRejectedUsers.filter((u) => u.botProfileId !== botId)
        writeFileData(fresh)
        await deps.cleanupBotReferences?.(botId, target.homeWorkspaceId)
      })
    },

    ensureHomeChat(botId: string): Promise<{ sessionId: string }> {
      return runExclusive(async () => {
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
      })
    },

    createChat(botId: string, title?: string): Promise<{ sessionId: string }> {
      return runExclusive(async () => {
        const bot = requireBot(botId)
        const session = createSessionForBot(bot, title?.trim() || `${bot.name} 的对话`)
        return { sessionId: session.id }
      })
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

    saveAvatarPng(botId: string, pngBytes: Uint8Array): Promise<BotProfile> {
      return runExclusive(async () => {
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
      })
    },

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
      botProfileId?: string
    }): Promise<void> {
      return runExclusive(async () => {
        if (!input.externalUserId || input.externalUserId === 'unknown') return
        const data = readFileData()
        const nowMs = now()
        const matches = (u: RejectedExternalUser): boolean =>
          u.source === input.source
          && u.externalUserId === input.externalUserId
          && u.feishuBotId === input.feishuBotId
          && u.botProfileId === input.botProfileId
        const existingIdx = data.recentRejectedUsers.findIndex(matches)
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
            ...(input.botProfileId ? { botProfileId: input.botProfileId } : {}),
            lastRejectedAt: nowMs,
            rejectCount: 1,
          })
        }
        data.recentRejectedUsers = list.slice(0, REJECTED_USER_MAX)
        writeFileData(data)
      })
    },

    listRejectedExternalUsers(): RejectedExternalUser[] {
      return [...readFileData().recentRejectedUsers].sort((a, b) => b.lastRejectedAt - a.lastRejectedAt)
    },

    addMemberFromRejected(botId: string, entry: RejectedExternalUser): Promise<BotMember | null> {
      return runExclusive(async () => {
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
        data.recentRejectedUsers = data.recentRejectedUsers.filter((u) => !(
          u.source === entry.source
          && u.externalUserId === entry.externalUserId
          && u.feishuBotId === entry.feishuBotId
          && u.botProfileId === entry.botProfileId
        ))
        writeFileData(data)
        return candidate
      })
    },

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

/** 把 UpdateBotInput 中显式给出的字段合并到最新快照上（不触碰 input 未包含的字段） */
function applyBotUpdatePatch(
  current: BotProfile,
  input: UpdateBotInput,
  allBots: BotProfile[],
  nowMs: number,
): BotProfile {
  const next: BotProfile = { ...current, members: [...current.members], updatedAt: nowMs }
  if (input.name !== undefined) next.name = validateBotName(input.name, allBots, current.id)
  if (input.purpose !== undefined) next.purpose = validateBotPurpose(input.purpose)
  if (input.avatar !== undefined) next.avatar = normalizeAvatar(input.avatar)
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
  return next
}

function assertSafeBotWorkspace(ws: BotWorkspacePort, expectedBotId: string): void {
  if (!ws.botId || ws.botId !== expectedBotId || !ws.slug.startsWith('bot-')) {
    throw new Error('bot_workspace_unsafe: 工作区不属于当前 Bot 或目录标识不合法')
  }
  const base = basename(resolve(ws.slug))
  if (base !== ws.slug || ws.slug === '..' || ws.slug.includes('/') || ws.slug.includes('\\')) {
    throw new Error('bot_workspace_unsafe: 拒绝删除非预期的目录路径')
  }
}

function normalizeAvatar(value: unknown): BotAvatar {
  if (!value || typeof value !== 'object') return { ...AVATAR_PRESET_DEFAULT }
  const a = value as Partial<BotAvatar>
  if (a.kind === 'preset' && typeof a.presetId === 'string' && PRESET_IDS.has(a.presetId)) {
    return { kind: 'preset', presetId: a.presetId as BotAvatar['presetId'] }
  }
  if (a.kind === 'initials') {
    const color = typeof a.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(a.color) ? a.color : '#5B7C99'
    return { kind: 'initials', color }
  }
  if (a.kind === 'image') return { kind: 'image', imageFile: 'avatar.png' }
  return { ...AVATAR_PRESET_DEFAULT }
}

function normalizeStoredBot(value: unknown, nowMs: number): BotProfile | null {
  if (!value || typeof value !== 'object') return null
  const b = value as Partial<BotProfile>
  if (typeof b.id !== 'string' || !b.id || typeof b.name !== 'string' || !b.name) return null
  if (typeof b.homeWorkspaceId !== 'string' || !b.homeWorkspaceId) return null

  const createdAt = typeof b.createdAt === 'number' && Number.isFinite(b.createdAt) ? b.createdAt : nowMs
  const updatedAt = typeof b.updatedAt === 'number' && Number.isFinite(b.updatedAt) ? b.updatedAt : createdAt
  const out: BotProfile = {
    id: b.id,
    name: b.name,
    purpose: typeof b.purpose === 'string' ? b.purpose : '',
    avatar: normalizeAvatar(b.avatar),
    paused: b.paused === true,
    homeWorkspaceId: b.homeWorkspaceId,
    members: sanitizeMembers(Array.isArray(b.members) ? b.members : []),
    createdAt,
    updatedAt,
  }
  if (typeof b.homeSessionId === 'string' && b.homeSessionId) out.homeSessionId = b.homeSessionId
  if (typeof b.channelId === 'string' && b.channelId) out.channelId = b.channelId
  if (typeof b.modelId === 'string' && b.modelId) out.modelId = b.modelId
  if (typeof b.reasoningLevel === 'string' && b.reasoningLevel) out.reasoningLevel = b.reasoningLevel
  if (b.permissionMode && (PROMA_PERMISSION_MODES as readonly string[]).includes(b.permissionMode)) {
    out.permissionMode = b.permissionMode as PromaPermissionMode
  }
  if (typeof b.templateId === 'string' && b.templateId) out.templateId = b.templateId
  if (typeof b.sidebarOrder === 'number' && Number.isFinite(b.sidebarOrder)) out.sidebarOrder = b.sidebarOrder
  return out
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

function isValidRejectedUser(value: unknown): value is RejectedExternalUser {
  if (!value || typeof value !== 'object') return false
  const r = value as Partial<RejectedExternalUser>
  return (r.source === 'feishu' || r.source === 'slack') && typeof r.externalUserId === 'string' && typeof r.lastRejectedAt === 'number'
}
