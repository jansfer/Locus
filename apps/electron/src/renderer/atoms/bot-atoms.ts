/**
 * Locus Bot（数字伙伴）Jotai 状态。
 *
 * 会话列表仍复用 agentSessionsAtom（按 session.botId 派生过滤），不维护第二份会话数据。
 */

import { atom } from 'jotai'
import type { BotProfile } from '@proma/shared'

export const botsAtom = atom<BotProfile[]>([])
export const botsLoadedAtom = atom(false)
export const selectedBotIdAtom = atom<string | null>(null)
export const newBotDialogOpenAtom = atom(false)

export type BotDetailTab = 'chats' | 'schedule' | 'soul' | 'feishu' | 'settings'
export const activeBotTabAtom = atom<BotDetailTab>('chats')
