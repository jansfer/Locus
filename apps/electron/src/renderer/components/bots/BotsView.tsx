import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { Bot as BotIcon, LayoutGrid, Loader2, Plus, Settings2 } from 'lucide-react'
import type { BotProfile } from '@proma/shared'
import { toast } from 'sonner'
import { useT } from '@/i18n'
import { translateBotError } from '@/lib/bot-error'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { botsAtom, botsLoadedAtom, selectedBotIdAtom, activeBotTabAtom, newBotDialogOpenAtom, type BotDetailTab } from '@/atoms/bot-atoms'
import { automationFormAtom } from '@/atoms/automation-atoms'
import { agentSessionsAtom } from '@/atoms/agent-atoms'
import { useBotNavigation } from '@/hooks/useBotNavigation'
import { AutomationFormView } from '@/components/automation/AutomationFormView'
import { BotAvatarView } from './BotAvatarView'
import { BotChatsTab } from './BotChatsTab'
import { BotScheduleTab } from './BotScheduleTab'
import { BotSoulTab } from './BotSoulTab'
import { BotFeishuTab } from './BotFeishuTab'
import { BotGeneralSettingsTab } from './BotGeneralSettingsTab'

const DETAIL_TABS: readonly BotDetailTab[] = ['chats', 'schedule', 'soul', 'feishu', 'settings']

export function BotsView(): React.ReactElement {
  const t = useT()
  const [bots, setBots] = useAtom(botsAtom)
  const loaded = useAtomValue(botsLoadedAtom)
  const [selectedBotId, setSelectedBotId] = useAtom(selectedBotIdAtom)
  const [activeTab, setActiveTab] = useAtom(activeBotTabAtom)
  const setNewBotOpen = useSetAtom(newBotDialogOpenAtom)
  const setAutomationForm = useSetAtom(automationFormAtom)
  const store = useStore()

  // 离开 schedule 标签、切换选中的 Bot 或卸载 BotsView 时，清理 Bot 来源的未保存表单草稿，避免串到全局规划页
  React.useEffect(() => {
    return () => {
      const current = store.get(automationFormAtom)
      if (current.open && current.draft?.botId) {
        setAutomationForm({ open: false, draft: null })
      }
    }
  }, [selectedBotId, activeTab, store, setAutomationForm])
  const automationFormOpen = useAtomValue(automationFormAtom).open
  const sessions = useAtomValue(agentSessionsAtom)
  const { openBotHomeChat, openBotDetail } = useBotNavigation()

  React.useEffect(() => {
    if (selectedBotId && loaded && !bots.some((b) => b.id === selectedBotId)) {
      setSelectedBotId(null)
    }
  }, [selectedBotId, loaded, bots, setSelectedBotId])

  const selectedBot = bots.find((b) => b.id === selectedBotId) ?? null

  return (
    <div className="flex h-full min-h-0 flex-1 bg-background text-foreground">
      {/* Bots 内部左侧列表 */}
      <div className="flex w-56 shrink-0 flex-col border-r border-border/70 bg-muted/15">
        <div className="flex items-center justify-between px-3 py-3">
          <button
            type="button"
            onClick={() => setSelectedBotId(null)}
            className="flex items-center gap-1.5 text-sm font-semibold hover:text-primary transition-colors"
          >
            <BotIcon size={15} />
            {t('bots.sectionTitle')}
          </button>
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={t('bots.newBot')}
            onClick={() => setNewBotOpen(true)}
          >
            <Plus size={15} />
          </Button>
        </div>

        <div className="px-2 pb-2">
          <button
            type="button"
            onClick={() => setSelectedBotId(null)}
            className={cn(
              'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors',
              selectedBotId === null ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50',
            )}
          >
            <LayoutGrid size={14} />
            {t('bots.overviewTitle')}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
          {bots.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setSelectedBotId(b.id)}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                selectedBotId === b.id ? 'bg-muted font-medium text-foreground' : 'text-foreground/80 hover:bg-muted/50',
              )}
            >
              <BotAvatarView avatar={b.avatar} name={b.name} botId={b.id} cacheKey={b.updatedAt} size={24} />
              <span className={cn('min-w-0 flex-1 truncate', b.paused && 'opacity-60')}>{b.name}</span>
              <span className={cn('size-1.5 rounded-full', b.paused ? 'bg-muted-foreground/40' : 'bg-emerald-500')} />
            </button>
          ))}
        </div>
      </div>

      {/* 右侧主区 */}
      <div className="flex min-w-0 flex-1 flex-col">
        {selectedBot && automationFormOpen && activeTab === 'schedule' ? (
          <AutomationFormView />
        ) : !loaded ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : selectedBot ? (
          <BotDetail
            key={selectedBot.id}
            bot={selectedBot}
            activeTab={activeTab}
            setActiveTab={(tab) => {
              if (tab !== 'schedule') setAutomationForm({ open: false, draft: null })
              setActiveTab(tab)
            }}
            sessionsCount={sessions.filter((s) => s.botId === selectedBot.id && !s.archived).length}
          />
        ) : (
          <BotsOverview
            bots={bots}
            loaded={loaded}
            onOpenHomeChat={(bot) => void openBotHomeChat(bot)}
            onOpenDetail={(botId) => openBotDetail(botId)}
            onCreate={() => setNewBotOpen(true)}
          />
        )}
      </div>
    </div>
  )
}

function BotDetail({
  bot,
  activeTab,
  setActiveTab,
  sessionsCount,
}: {
  bot: BotProfile
  activeTab: BotDetailTab
  setActiveTab: (tab: BotDetailTab) => void
  sessionsCount: number
}): React.ReactElement {
  const t = useT()
  const setBots = useSetAtom(botsAtom)
  const { openBotHomeChat } = useBotNavigation()
  const [openingHome, setOpeningHome] = React.useState(false)

  const togglePaused = async (enabled: boolean): Promise<void> => {
    try {
      const updated = await window.electronAPI.updateBot({ id: bot.id, paused: !enabled })
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
    } catch (err) {
      toast.error(translateBotError(err, t))
    }
  }

  return (
    <>
      <div className="border-b border-border/70 px-5 pt-4 pb-3 space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <BotAvatarView avatar={bot.avatar} name={bot.name} botId={bot.id} cacheKey={bot.updatedAt} size={48} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold truncate">{bot.name}</h2>
                {bot.paused && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{t('bots.pausedBadge')}</span>}
              </div>
              <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{bot.purpose || t('bots.overviewDesc')}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
              <Switch checked={!bot.paused} onCheckedChange={(v) => void togglePaused(v)} />
              {t('bots.header.pauseLabel')}
            </label>
            <Button
              size="sm"
              disabled={openingHome}
              onClick={() => {
                setOpeningHome(true)
                void openBotHomeChat(bot).finally(() => setOpeningHome(false))
              }}
            >
              {openingHome && <Loader2 size={13} className="mr-1.5 animate-spin" />}
              {t('bots.openHomeChat')}
            </Button>
          </div>
        </div>

        {bot.paused && (
          <p className="rounded-lg bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300">{t('bots.header.pausedNotice')}</p>
        )}

        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as BotDetailTab)}>
          <TabsList className="h-9">
            {DETAIL_TABS.map((tab) => (
              <TabsTrigger key={tab} value={tab} className="text-xs">
                {t(`bots.tabs.${tab}`)}
                {tab === 'chats' && sessionsCount > 0 ? ` (${sessionsCount})` : ''}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-3xl">
          {activeTab === 'chats' && <BotChatsTab bot={bot} />}
          {activeTab === 'schedule' && <BotScheduleTab bot={bot} />}
          {activeTab === 'soul' && <BotSoulTab bot={bot} />}
          {activeTab === 'feishu' && <BotFeishuTab bot={bot} />}
          {activeTab === 'settings' && <BotGeneralSettingsTab bot={bot} />}
        </div>
      </div>
    </>
  )
}

function BotsOverview({
  bots,
  loaded,
  onOpenHomeChat,
  onOpenDetail,
  onCreate,
}: {
  bots: BotProfile[]
  loaded: boolean
  onOpenHomeChat: (bot: BotProfile) => void
  onOpenDetail: (botId: string) => void
  onCreate: () => void
}): React.ReactElement {
  const t = useT()

  if (bots.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <div className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <BotIcon size={28} />
        </div>
        <h3 className="text-lg font-semibold">{t('bots.emptyTitle')}</h3>
        {loaded ? (
          <p className="mt-2 max-w-md text-sm text-muted-foreground leading-relaxed">{t('bots.emptyDesc')}</p>
        ) : (
          <Loader2 className="mt-3 size-5 animate-spin text-muted-foreground" />
        )}
        <Button className="mt-6" onClick={onCreate}>
          <Plus size={15} className="mr-1.5" />
          {t('bots.createFirst')}
        </Button>
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">{t('bots.overviewTitle')}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t('bots.overviewDesc')}</p>
          </div>
          <Button size="sm" onClick={onCreate}>
            <Plus size={14} className="mr-1" />
            {t('bots.newBot')}
          </Button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {bots.map((bot) => (
            <div key={bot.id} className="flex flex-col gap-3 rounded-2xl border border-border/70 bg-card p-4 shadow-sm">
              <div className="flex items-center gap-3">
                <BotAvatarView avatar={bot.avatar} name={bot.name} botId={bot.id} cacheKey={bot.updatedAt} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-sm">{bot.name}</span>
                    {bot.paused && <span className="text-[10px] rounded bg-muted px-1.5 py-0.5 text-muted-foreground">{t('bots.pausedBadge')}</span>}
                  </div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed min-h-[2rem]">{bot.purpose}</p>
              <div className="flex items-center justify-between pt-1">
                <Button size="sm" onClick={() => onOpenHomeChat(bot)}>{t('bots.openHomeChat')}</Button>
                <Button size="sm" variant="outline" onClick={() => onOpenDetail(bot.id)}>
                  <Settings2 size={13} className="mr-1" />
                  {t('bots.header.settingsBtn')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
