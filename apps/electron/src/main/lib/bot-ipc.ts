/**
 * Locus Bot IPC handler 注册与运行时钩子注入。
 *
 * 单独放在模块中并在 ipc.ts 的 registerIpcHandlers 里调用一次，避免 ipc.ts 继续膨胀。
 */

import { BrowserWindow, ipcMain } from 'electron'
import {
  AUTOMATION_IPC_CHANNELS,
  BOT_IPC_CHANNELS,
  type BotProfile,
  type CreateBotInput,
  type RejectedExternalUser,
  type UpdateBotInput,
} from '@proma/shared'
import {
  bindFeishuAppToProfile,
  botProfileManager,
  getBotAvatarDataUrl,
  initBotRuntimeHooks,
  notifyBotChanged,
  uploadBotAvatar,
} from './bot-service'
import { feishuBridgeManager } from './feishu-bridge-manager'
import { getFeishuBotById } from './feishu-config'


function broadcastBotsChanged(event: { type: 'created' | 'updated' | 'deleted'; botId: string }): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(BOT_IPC_CHANNELS.CHANGED, event)
  }
}

function restartOrStopFeishuApp(feishuBotId: string): void {
  const cfg = getFeishuBotById(feishuBotId)
  if (cfg?.enabled && cfg.appId && cfg.appSecret) {
    feishuBridgeManager.restartBot(feishuBotId).catch((err: unknown) => {
      console.error(`[Bot IPC] 重启飞书应用 Bridge 失败 (${feishuBotId}):`, err)
    })
  } else {
    feishuBridgeManager.stopBot(feishuBotId)
  }
}

function assertObject(value: unknown, label: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 必须是对象`)
  }
}

function assertNonEmptyString(value: unknown, label: string): void {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} 必填`)
}

/** 幂等注册 Bot 相关 IPC handler，并注入 Bridge 生命周期钩子 */
export function registerBotIpcHandlers(): void {
  initBotRuntimeHooks({
    restartOrStopFeishuApp,
    syncFeishuWorkspaceForSession: (sessionId, workspaceId) => {
      feishuBridgeManager.syncWorkspaceForSession(sessionId, workspaceId)
    },
    onBotsChanged: broadcastBotsChanged,
    onAutomationsChanged: () => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(AUTOMATION_IPC_CHANNELS.CHANGED)
      }
    },
  })

  // 先移除旧 handler，兼容启动失败兜底路径二次调用 registerIpcHandlers 的场景
  const channels = Object.values(BOT_IPC_CHANNELS).filter((c) => c !== BOT_IPC_CHANNELS.CHANGED)
  for (const ch of channels) ipcMain.removeHandler(ch)

  ipcMain.handle(BOT_IPC_CHANNELS.LIST, (): BotProfile[] => botProfileManager.list())

  ipcMain.handle(BOT_IPC_CHANNELS.CREATE, async (_, input: CreateBotInput): Promise<BotProfile> => {
    assertObject(input, 'input')
    assertNonEmptyString(input.name, 'name')
    const bot = await botProfileManager.create(input)
    notifyBotChanged('created', bot.id)
    return bot
  })

  ipcMain.handle(BOT_IPC_CHANNELS.UPDATE, async (_, input: UpdateBotInput): Promise<BotProfile> => {
    assertObject(input, 'input')
    assertNonEmptyString(input.id, 'id')
    const bot = await botProfileManager.update(input)
    notifyBotChanged('updated', bot.id)
    return bot
  })

  ipcMain.handle(
    BOT_IPC_CHANNELS.DELETE,
    async (_, input: { id: string; deleteWorkspaceFiles?: boolean }): Promise<{ ok: true }> => {
      assertObject(input, 'input')
      assertNonEmptyString(input.id, 'id')
      await botProfileManager.delete(input.id, { deleteWorkspaceFiles: input.deleteWorkspaceFiles === true })
      notifyBotChanged('deleted', input.id)
      return { ok: true }
    },
  )

  ipcMain.handle(BOT_IPC_CHANNELS.GET_SOUL, (_, input: { botId: string }) => {
    assertObject(input, 'input')
    assertNonEmptyString(input.botId, 'botId')
    return {
      ...botProfileManager.getSoul(input.botId),
      soulPath: botProfileManager.getHomePaths(input.botId).soulPath,
    }
  })

  ipcMain.handle(
    BOT_IPC_CHANNELS.SAVE_SOUL,
    (_, input: { botId: string; content: string; expectedContent?: string }) => {
      assertObject(input, 'input')
      assertNonEmptyString(input.botId, 'botId')
      if (typeof input.content !== 'string') throw new Error('content 必须是字符串')
      botProfileManager.saveSoul(input.botId, input.content, input.expectedContent)
      notifyBotChanged('updated', input.botId)
      return {
        ...botProfileManager.getSoul(input.botId),
        soulPath: botProfileManager.getHomePaths(input.botId).soulPath,
      }
    },
  )

  ipcMain.handle(BOT_IPC_CHANNELS.ENSURE_HOME_CHAT, async (_, input: { botId: string }) => {
    assertObject(input, 'input')
    assertNonEmptyString(input.botId, 'botId')
    return botProfileManager.ensureHomeChat(input.botId)
  })

  ipcMain.handle(BOT_IPC_CHANNELS.CREATE_CHAT, async (_, input: { botId: string; title?: string }) => {
    assertObject(input, 'input')
    assertNonEmptyString(input.botId, 'botId')
    return botProfileManager.createChat(input.botId, input.title)
  })

  ipcMain.handle(
    BOT_IPC_CHANNELS.UPLOAD_AVATAR,
    (_, input: { botId: string; dataBase64: string; extension: 'png' | 'jpg' | 'jpeg' | 'webp' }) => {
      assertObject(input, 'input')
      assertNonEmptyString(input.botId, 'botId')
      return uploadBotAvatar(input.botId, input.dataBase64, input.extension)
    },
  )

  ipcMain.handle(BOT_IPC_CHANNELS.AVATAR_DATA, (_, input: { botId: string }) => {
    assertObject(input, 'input')
    assertNonEmptyString(input.botId, 'botId')
    return getBotAvatarDataUrl(input.botId)
  })

  ipcMain.handle(
    BOT_IPC_CHANNELS.BIND_FEISHU_APP,
    (_, input: { botProfileId: string | null; feishuBotId: string }) => {
      assertObject(input, 'input')
      assertNonEmptyString(input.feishuBotId, 'feishuBotId')
      if (input.botProfileId !== null) assertNonEmptyString(input.botProfileId, 'botProfileId')
      return bindFeishuAppToProfile(input.botProfileId, input.feishuBotId)
    },
  )

  ipcMain.handle(BOT_IPC_CHANNELS.LIST_REJECTED_USERS, (): RejectedExternalUser[] =>
    botProfileManager.listRejectedExternalUsers())

  ipcMain.handle(
    BOT_IPC_CHANNELS.ADD_REJECTED_USER,
    async (_, input: { botId: string; entry: RejectedExternalUser }) => {
      assertObject(input, 'input')
      assertNonEmptyString(input.botId, 'botId')
      assertObject(input.entry, 'entry')
      const member = await botProfileManager.addMemberFromRejected(input.botId, input.entry)
      if (!member) throw new Error('bot_not_found: Bot 不存在')
      const updated = botProfileManager.getById(input.botId)!
      notifyBotChanged('updated', input.botId)
      return updated
    },
  )
}
