import { useCallback } from 'react'
import { useSetAtom } from 'jotai'
import { toast } from 'sonner'
import type { BotProfile } from '@proma/shared'
import { useT } from '@/i18n'
import { useOpenSession } from './useOpenSession'
import {
  activeBotTabAtom,
  selectedBotIdAtom,
  type BotDetailTab,
} from '@/atoms/bot-atoms'
import { activeViewAtom } from '@/atoms/active-view'
import { automationFormAtom } from '@/atoms/automation-atoms'
import { agentSessionsAtom } from '@/atoms/agent-atoms'

/** Bot 入口与 Home Chat / 主题会话跳转动作集合 */
export function useBotNavigation(): {
  openBotHomeChat: (bot: BotProfile) => Promise<void>
  openBotSessionInWorkspace: (sessionId: string) => Promise<void>
  openBotDetail: (botId: string, tab?: BotDetailTab) => void
  createBotTopicChat: (bot: BotProfile) => Promise<void>
} {
  const t = useT()
  const openSession = useOpenSession()
  const setSelectedBotId = useSetAtom(selectedBotIdAtom)
  const setActiveBotTab = useSetAtom(activeBotTabAtom)
  const setActiveView = useSetAtom(activeViewAtom)
  const setAutomationForm = useSetAtom(automationFormAtom)
  const setAgentSessions = useSetAtom(agentSessionsAtom)

  const refreshSessions = useCallback(async (): Promise<void> => {
    try {
      const list = await window.electronAPI.listAgentSessions()
      setAgentSessions(list)
    } catch (error) {
      console.warn('[Bots] 刷新会话列表失败:', error)
    }
  }, [setAgentSessions])

  const openBotSessionInWorkspace = useCallback(async (sessionId: string): Promise<void> => {
    const sessions = await window.electronAPI.listAgentSessions()
    setAgentSessions(sessions)
    const meta = sessions.find((s) => s.id === sessionId)
    openSession('agent', sessionId, meta?.title ?? t('bots.untitled'))
  }, [openSession, setAgentSessions, t])

  const openBotHomeChat = useCallback(async (bot: BotProfile): Promise<void> => {
    setSelectedBotId(bot.id)
    try {
      const { sessionId } = await window.electronAPI.ensureBotHomeChat(bot.id)
      await openBotSessionInWorkspace(sessionId)
    } catch (error) {
      console.error('[Bots] 打开 Home Chat 失败:', error)
      toast.error(t('bots.chats.createFailed'), {
        description: error instanceof Error ? error.message : undefined,
      })
    }
  }, [openBotSessionInWorkspace, setSelectedBotId, t])

  const openBotDetail = useCallback((botId: string, tab?: BotDetailTab): void => {
    const nextTab = tab ?? 'chats'
    // 非定时标签页进入时清掉遗留的自动化表单草稿，避免遮挡 Bot 设置
    if (nextTab !== 'schedule') setAutomationForm({ open: false, draft: null })
    setSelectedBotId(botId)
    setActiveBotTab(nextTab)
    setActiveView('bots')
  }, [setActiveBotTab, setActiveView, setAutomationForm, setSelectedBotId])

  const createBotTopicChat = useCallback(async (bot: BotProfile): Promise<void> => {
    try {
      const { sessionId } = await window.electronAPI.createBotChat(bot.id)
      await refreshSessions()
      await openBotSessionInWorkspace(sessionId)
    } catch (error) {
      console.error('[Bots] 新建主题对话失败:', error)
      toast.error(t('bots.chats.createFailed'), {
        description: error instanceof Error ? error.message : undefined,
      })
    }
  }, [openBotSessionInWorkspace, refreshSessions, t])

  return { openBotHomeChat, openBotSessionInWorkspace, openBotDetail, createBotTopicChat }
}
