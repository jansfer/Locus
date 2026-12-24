import * as React from 'react'
import { useAtomValue } from 'jotai'
import { MessageSquare, Plus } from 'lucide-react'
import type { BotProfile } from '@proma/shared'
import { useT, formatDate } from '@/i18n'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { agentSessionsAtom } from '@/atoms/agent-atoms'
import { useBotNavigation } from '@/hooks/useBotNavigation'

export function BotChatsTab({ bot }: { bot: BotProfile }): React.ReactElement {
  const t = useT()
  const sessions = useAtomValue(agentSessionsAtom)
  const { openBotSessionInWorkspace, createBotTopicChat } = useBotNavigation()

  const botSessions = React.useMemo(
    () => sessions
      .filter((s) => s.botId === bot.id && !s.archived && !s.isDraft)
      .sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions, bot.id],
  )

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{botSessions.length}</span>
        <Button size="sm" variant="outline" onClick={() => void createBotTopicChat(bot)}>
          <Plus size={14} className="mr-1" />
          {t('bots.chats.newChat')}
        </Button>
      </div>

      {botSessions.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-10 text-center">
          <MessageSquare size={24} className="mb-2 text-muted-foreground/60" />
          <p className="text-sm text-muted-foreground max-w-sm">{t('bots.chats.empty')}</p>
        </div>
      ) : (
        <div className="space-y-1.5">
          {botSessions.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => void openBotSessionInWorkspace(s.id)}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-border/60 bg-card px-3.5 py-2.5 text-left transition-colors hover:bg-muted/60"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">{s.title || t('bots.chats.openSession')}</span>
                  {s.id === bot.homeSessionId && <Badge variant="secondary">{t('bots.chats.homeTag')}</Badge>}
                  {s.sourceAutomationId && <Badge variant="outline">{t('bots.chats.automationTag')}</Badge>}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {formatDate(s.updatedAt, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                </p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
