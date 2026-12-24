import * as React from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { Clock, Play, Plus, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import type { Automation, BotProfile } from '@proma/shared'
import { useT, formatDate } from '@/i18n'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { automationFormAtom, automationsAtom, automationToDraft, createEmptyDraft } from '@/atoms/automation-atoms'
import { agentChannelIdAtom, agentModelIdAtom } from '@/atoms/agent-atoms'
import { useBotNavigation } from '@/hooks/useBotNavigation'

export function BotScheduleTab({ bot }: { bot: BotProfile }): React.ReactElement {
  const t = useT()
  const automations = useAtomValue(automationsAtom)
  const defaultChannelId = useAtomValue(agentChannelIdAtom)
  const defaultModelId = useAtomValue(agentModelIdAtom)
  const setAutomationForm = useSetAtom(automationFormAtom)
  const setAutomations = useSetAtom(automationsAtom)
  const { openBotSessionInWorkspace } = useBotNavigation()
  const [busyId, setBusyId] = React.useState<string | null>(null)

  const botAutomations = React.useMemo(
    () => automations.filter((a) => a.botId === bot.id).sort((a, b) => b.updatedAt - a.updatedAt),
    [automations, bot.id],
  )

  const refreshAutomations = async (): Promise<void> => {
    const list = await window.electronAPI.listAutomations()
    setAutomations(list)
  }

  const createNew = (): void => {
    const base = createEmptyDraft()
    setAutomationForm({
      open: true,
      draft: {
        ...base,
        name: `${bot.name} - `,
        botId: bot.id,
        workspaceId: bot.homeWorkspaceId,
        channelId: bot.channelId ?? defaultChannelId ?? '',
        modelId: bot.modelId ?? defaultModelId ?? undefined,
        sessionMode: 'daily',
      },
    })
  }

  const toggleActive = async (a: Automation, active: boolean): Promise<void> => {
    setBusyId(a.id)
    try {
      await window.electronAPI.updateAutomation({ id: a.id, active })
      await refreshAutomations()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyId(null)
    }
  }

  const runNow = async (a: Automation): Promise<void> => {
    setBusyId(a.id)
    try {
      await window.electronAPI.runAutomationNow(a.id)
      await refreshAutomations()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyId(null)
    }
  }

  const lastRunStatusLabel = (a: Automation): string | null => {
    const last = a.runHistory[a.runHistory.length - 1]
    if (!last) return t('bots.schedule.neverRun')
    const label = last.status === 'success'
      ? t('bots.schedule.statusSuccess')
      : last.status === 'error'
        ? t('bots.schedule.statusError')
        : t('bots.schedule.statusSkipped')
    return `${label} · ${formatDate(last.runAt, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        {bot.paused ? (
          <span className="text-xs text-amber-600 dark:text-amber-400">{t('bots.schedule.pausedByBot')}</span>
        ) : (
          <span />
        )}
        <Button size="sm" onClick={createNew}>
          <Plus size={14} className="mr-1" />
          {t('bots.schedule.newAutomation')}
        </Button>
      </div>

      {botAutomations.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-10 text-center">
          <Clock size={24} className="mb-2 text-muted-foreground/60" />
          <p className="text-sm text-muted-foreground max-w-sm">{t('bots.schedule.empty')}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {botAutomations.map((a) => {
            const last = a.runHistory[a.runHistory.length - 1]
            return (
              <div key={a.id} className="rounded-xl border border-border/60 bg-card p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate">{a.name}</span>
                      <Badge variant={a.active ? 'secondary' : 'outline'}>
                        {a.active ? t('bots.schedule.activeStatus') : t('bots.schedule.pausedStatus')}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2">{a.prompt}</p>
                  </div>
                  <Switch
                    checked={a.active}
                    disabled={busyId === a.id}
                    aria-label={a.name}
                    onCheckedChange={(checked) => void toggleActive(a, checked)}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{t('bots.schedule.lastRun')}：{lastRunStatusLabel(a)}</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2"
                      disabled={busyId === a.id}
                      onClick={() => void runNow(a)}
                    >
                      <Play size={12} className="mr-1" />
                      {t('bots.schedule.runNow')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2"
                      onClick={() => setAutomationForm({ open: true, draft: automationToDraft(a) })}
                    >
                      <Pencil size={12} className="mr-1" />
                      {t('bots.schedule.edit')}
                    </Button>
                    {last?.sessionId && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2"
                        onClick={() => void openBotSessionInWorkspace(last.sessionId)}
                      >
                        {t('bots.schedule.viewRun')}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
