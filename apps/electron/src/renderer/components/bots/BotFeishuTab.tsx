import * as React from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { ExternalLink, Loader2, RefreshCw, ShieldAlert, Trash2, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import type {
  BotProfile,
  FeishuBotConfig,
  RejectedExternalUser,
} from '@proma/shared'
import { filterRejectedUsersForBot } from '@proma/shared'
import { useT, formatDate } from '@/i18n'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Alert } from '@/components/ui/alert'
import { botsAtom } from '@/atoms/bot-atoms'
import { feishuBotStatesAtom } from '@/atoms/feishu-atoms'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'
import { translateBotError } from '@/lib/bot-error'

const ANY_APP_SCOPE = '__any__'

export function BotFeishuTab({ bot }: { bot: BotProfile }): React.ReactElement {
  const t = useT()
  const setBots = useSetAtom(botsAtom)
  const feishuStates = useAtomValue(feishuBotStatesAtom)
  const setSettingsOpen = useSetAtom(settingsOpenAtom)
  const setSettingsTab = useSetAtom(settingsTabAtom)

  const [feishuApps, setFeishuApps] = React.useState<FeishuBotConfig[]>([])
  const [selectedAppId, setSelectedAppId] = React.useState('')
  const [loadingApps, setLoadingApps] = React.useState(true)
  const [bindingBusy, setBindingBusy] = React.useState(false)

  const [memberId, setMemberId] = React.useState('')
  const [memberName, setMemberName] = React.useState('')
  const [memberScope, setMemberScope] = React.useState(ANY_APP_SCOPE)
  const [memberBusy, setMemberBusy] = React.useState(false)

  const [rejected, setRejected] = React.useState<RejectedExternalUser[]>([])

  const loadFeishuApps = React.useCallback(async (): Promise<void> => {
    try {
      const cfg = await window.electronAPI.getFeishuMultiConfig()
      setFeishuApps(cfg.bots)
      const bound = cfg.bots.find((b) => b.botProfileId === bot.id)
      if (bound) setSelectedAppId((prev) => prev || bound.id)
    } catch (error) {
      console.error('[Bots] 加载飞书应用配置失败:', error)
    } finally {
      setLoadingApps(false)
    }
  }, [bot.id])

  const loadRejected = React.useCallback(async (): Promise<void> => {
    try {
      setRejected(await window.electronAPI.listRejectedBotUsers())
    } catch (error) {
      console.warn('[Bots] 加载拦截用户记录失败:', error)
    }
  }, [])

  React.useEffect(() => {
    void loadFeishuApps()
    void loadRejected()
    const timer = setInterval(() => { void loadRejected() }, 20_000)
    return () => clearInterval(timer)
  }, [loadFeishuApps, loadRejected])

  const applyBotUpdate = (updated: BotProfile): void => {
    setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
  }

  const bindApp = async (targetBotProfileId: string | null, feishuBotId: string): Promise<void> => {
    setBindingBusy(true)
    try {
      await window.electronAPI.bindFeishuAppToBot(targetBotProfileId, feishuBotId)
      await loadFeishuApps()
      toast.success(t('bots.feishu.bindSuccess'))
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setBindingBusy(false)
    }
  }

  const feishuMembers = bot.members.filter((m) => m.source === 'feishu')
  const boundApps = feishuApps.filter((b) => b.botProfileId === bot.id)
  const visibleRejected = filterRejectedUsersForBot(rejected, bot.id, boundApps.map((a) => a.id))

  const addMember = async (m: { source: 'feishu'; externalUserId: string; displayName?: string; externalWorkspaceId?: string }): Promise<void> => {
    setMemberBusy(true)
    try {
      const updated = await window.electronAPI.updateBot({ id: bot.id, members: [...bot.members, m] })
      applyBotUpdate(updated)
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setMemberBusy(false)
    }
  }

  const handleAddMemberForm = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const id = memberId.trim()
    if (!id) return
    const externalWorkspaceId = memberScope === ANY_APP_SCOPE ? undefined : memberScope
    await addMember({
      source: 'feishu',
      externalUserId: id,
      ...(memberName.trim() ? { displayName: memberName.trim() } : {}),
      ...(externalWorkspaceId ? { externalWorkspaceId } : {}),
    })
    setMemberId('')
    setMemberName('')
  }

  const removeMember = async (idxInAll: number): Promise<void> => {
    const next = bot.members.filter((_, i) => i !== idxInAll)
    const updated = await window.electronAPI.updateBot({ id: bot.id, members: next }).catch((err: unknown) => {
      toast.error(translateBotError(err, t))
      return null
    })
    if (updated) applyBotUpdate(updated)
  }

  const statusLabel = (status: string | undefined): string => {
    if (status === 'connected') return t('bots.feishu.statusConnected')
    if (status === 'connecting') return t('bots.feishu.statusConnecting')
    if (status === 'error') return t('bots.feishu.statusError')
    return t('bots.feishu.statusDisconnected')
  }

  return (
    <div className="space-y-6">
      {/* 飞书连接器 */}
      <section className="space-y-4 rounded-xl border border-border/60 bg-card p-4">
        <h3 className="text-sm font-semibold">{t('bots.feishu.connectorTitle')}</h3>
        <p className="text-xs text-muted-foreground leading-relaxed">{t('bots.feishu.connectorDesc')}</p>

        <div className="space-y-2">
          <Label className="text-xs">{t('bots.feishu.boundLabel')}</Label>
          {loadingApps ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : boundApps.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('bots.feishu.noneBound')}</p>
          ) : (
            boundApps.map((app) => (
              <div key={app.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{app.name}</span>
                    <Badge variant={feishuStates[app.id]?.status === 'connected' ? 'default' : 'secondary'}>
                      {statusLabel(feishuStates[app.id]?.status)}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground font-mono">{app.appId}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={bindingBusy}
                  onClick={() => void bindApp(null, app.id)}
                >
                  {t('bots.feishu.unbindBtn')}
                </Button>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[200px] flex-1 space-y-1.5">
            <Label className="text-xs">{t('bots.feishu.selectPlaceholder')}</Label>
            <Select value={selectedAppId || undefined} onValueChange={setSelectedAppId}>
              <SelectTrigger><SelectValue placeholder={t('bots.feishu.selectPlaceholder')} /></SelectTrigger>
              <SelectContent>
                {feishuApps.map((app) => {
                  const boundToOther = Boolean(app.botProfileId && app.botProfileId !== bot.id)
                  return (
                    <SelectItem key={app.id} value={app.id} disabled={boundToOther}>
                      {app.name}{boundToOther ? `（${t('bots.feishu.boundToOtherShort')}）` : ''}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
          </div>
          <Button
            size="sm"
            disabled={!selectedAppId || bindingBusy}
            onClick={() => void bindApp(bot.id, selectedAppId)}
          >
            {t('bots.feishu.bindBtn')}
          </Button>
        </div>

        <p className="text-xs text-muted-foreground/80 leading-relaxed">{t('bots.feishu.resetHint')}</p>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/30 px-3 py-2 text-xs">
          <span className="text-muted-foreground">{t('bots.feishu.manageHint')}</span>
          <Button
            size="sm"
            variant="ghost"
            className="h-7"
            onClick={() => {
              setSettingsTab('bots')
              setSettingsOpen(true)
            }}
          >
            <ExternalLink size={12} className="mr-1" />
            {t('bots.feishu.goFeishuSettings')}
          </Button>
        </div>
      </section>

      {/* Who can ask 白名单 */}
      <section className="space-y-4 rounded-xl border border-border/60 bg-card p-4">
        <h3 className="text-sm font-semibold">{t('bots.feishu.whitelistTitle')}</h3>
        <p className="text-xs text-muted-foreground leading-relaxed">{t('bots.feishu.whitelistDesc')}</p>
        <Alert className="py-2.5 text-xs flex items-start gap-2">
          <ShieldAlert size={14} className="shrink-0 mt-0.5 text-amber-500" />
          <span>{t('bots.feishu.securityAlert')}</span>
        </Alert>

        {feishuMembers.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('bots.feishu.membersEmpty')}</p>
        ) : (
          <div className="space-y-1.5">
            {feishuMembers.map((m) => {
              const originalIdx = bot.members.findIndex((bm) =>
                bm === m
                || (bm.source === m.source && bm.externalUserId === m.externalUserId && bm.externalWorkspaceId === m.externalWorkspaceId))
              const scopeApp = m.externalWorkspaceId ? feishuApps.find((a) => a.id === m.externalWorkspaceId) : undefined
              return (
                <div key={`${m.externalWorkspaceId ?? ''}-${m.externalUserId}`} className="flex items-center justify-between gap-2 rounded-lg border border-border/50 px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{m.displayName || m.externalUserId}</div>
                    <div className="text-[11px] text-muted-foreground font-mono truncate">
                      {m.externalUserId}
                      {scopeApp ? ` · ${scopeApp.name}` : ''}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    aria-label={t('bots.feishu.removeBtn')}
                    onClick={() => void removeMember(originalIdx >= 0 ? originalIdx : 0)}
                  >
                    <Trash2 size={13} />
                  </Button>
                </div>
              )
            })}
          </div>
        )}

        <form onSubmit={(e) => void handleAddMemberForm(e)} className="space-y-2.5 rounded-lg bg-muted/20 p-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">{t('bots.feishu.memberIdLabel')}</Label>
              <Input value={memberId} onChange={(e) => setMemberId(e.target.value)} placeholder={t('bots.feishu.memberIdPlaceholder')} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('bots.feishu.memberNameLabel')}</Label>
              <Input value={memberName} onChange={(e) => setMemberName(e.target.value)} placeholder={t('bots.feishu.memberNamePlaceholder')} />
            </div>
          </div>
          {boundApps.length > 1 && (
            <div className="space-y-1">
              <Label className="text-xs">{t('bots.feishu.appScopeLabel')}</Label>
              <Select value={memberScope} onValueChange={setMemberScope}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY_APP_SCOPE}>{t('bots.feishu.appScopeAny')}</SelectItem>
                  {boundApps.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={!memberId.trim() || memberBusy}>
              <UserPlus size={13} className="mr-1.5" />
              {t('bots.feishu.addMemberBtn')}
            </Button>
          </div>
        </form>
      </section>

      {/* 最近被拦截的用户 */}
      <section className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">{t('bots.feishu.rejectedTitle')}</h3>
          <Button size="sm" variant="ghost" className="h-7" onClick={() => void loadRejected()}>
            <RefreshCw size={12} className="mr-1" />
            {t('bots.feishu.refreshBtn')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">{t('bots.feishu.rejectedDesc')}</p>
        {visibleRejected.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('bots.feishu.rejectedEmpty')}</p>
        ) : (
          <div className="space-y-1.5">
            {visibleRejected.map((entry) => {
              const alreadyAdded = feishuMembers.some(
                (m) => m.externalUserId === entry.externalUserId && (!entry.feishuBotId || !m.externalWorkspaceId || m.externalWorkspaceId === entry.feishuBotId),
              )
              return (
                <div key={`${entry.feishuBotId ?? ''}-${entry.externalUserId}`} className="flex items-center justify-between gap-2 rounded-lg border border-border/50 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{entry.displayName || entry.externalUserId}</div>
                    <div className="text-[11px] text-muted-foreground font-mono truncate">
                      {entry.externalUserId}
                      {entry.feishuBotName ? ` · ${entry.feishuBotName}` : ''}
                      {' · '}{t('bots.feishu.attemptCount', { n: entry.rejectCount })}
                      {' · '}{formatDate(entry.lastRejectedAt, { hour: '2-digit', minute: '2-digit' })}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={alreadyAdded}
                    onClick={() => void (async () => {
                      try {
                        const updated = await window.electronAPI.addRejectedUserToBot(bot.id, entry)
                        applyBotUpdate(updated)
                        await loadRejected()
                      } catch (err) {
                        toast.error(translateBotError(err, t))
                      }
                    })()}
                  >
                    {t('bots.feishu.addRejectedBtn')}
                  </Button>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
