/**
 * Locus Bot（数字伙伴）Jotai 状态。
 *
 * 会话列表仍复用 agentSessionsAtom（按 session.botId 派生过滤），不维护第二份会话数据。
 */

import { atom } from 'jotai'
import type { BotProfile } from '@proma/shared'
import { agentSessionsAtom } from './agent-atoms'

export const botsAtom = atom<BotProfile[]>([])
export const botsLoadedAtom = atom(false)
export const selectedBotIdAtom = atom<string | null>(null)
export const newBotDialogOpenAtom = atom(false)

export type BotDetailTab = 'chats' | 'schedule' | 'soul' | 'feishu' | 'settings'
export const activeBotTabAtom = atom<BotDetailTab>('chats')

/** 当前选中的 Bot 对应的非归档会话列表（按最近更新倒序） */
export const botDetailSessionsAtom = atom((get) => {
  const id = get(selectedBotIdAtom)
  if (!id) return []
  return get(agentSessionsAtom)
    .filter((s) => s.botId === id && !s.archived && !s.isDraft)
    .sort((a, b) => b.updatedAt - a.updatedAt)
})
