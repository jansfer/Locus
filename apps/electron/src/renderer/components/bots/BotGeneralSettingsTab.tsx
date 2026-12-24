import * as React from 'react'
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import { resolveNonBotFallbackWorkspaceId } from '@proma/shared'
import { FolderOpen, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { BotAvatar, BotProfile } from '@proma/shared'
import { useT } from '@/i18n'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { ModelSelector } from '@/components/chat/ModelSelector'
import { agentSessionsAtom, agentWorkspacesAtom, currentAgentWorkspaceIdAtom } from '@/atoms/agent-atoms'
import { botsAtom, selectedBotIdAtom } from '@/atoms/bot-atoms'
import { translateBotError } from '@/lib/bot-error'
import { BotAvatarPicker, type PendingAvatarImage } from './BotAvatarPicker'

export function BotGeneralSettingsTab({ bot }: { bot: BotProfile }): React.ReactElement {
  const t = useT()
  const setBots = useSetAtom(botsAtom)
  const setAgentWorkspaces = useSetAtom(agentWorkspacesAtom)
  const setAgentSessions = useSetAtom(agentSessionsAtom)
  const setCurrentWorkspaceId = useSetAtom(currentAgentWorkspaceIdAtom)
  const setSelectedBotId = useSetAtom(selectedBotIdAtom)
  const store = useStore()
  const workspaces = useAtomValue(agentWorkspacesAtom)
  const homeWorkspace = workspaces.find((w) => w.id === bot.homeWorkspaceId)

  const [name, setName] = React.useState(bot.name)
  const [purpose, setPurpose] = React.useState(bot.purpose)
  const [permissionMode, setPermissionMode] = React.useState<'bypassPermissions' | 'plan'>(
    bot.permissionMode === 'plan' ? 'plan' : 'bypassPermissions',
  )
  const [savingBasic, setSavingBasic] = React.useState(false)
  const [savingLaunch, setSavingLaunch] = React.useState(false)
  const [uploadingAvatar, setUploadingAvatar] = React.useState(false)
  const [projectBusy, setProjectBusy] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)
  const [deleteFiles, setDeleteFiles] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)

  React.useEffect(() => {
    setName(bot.name)
    setPurpose(bot.purpose)
    setPermissionMode(bot.permissionMode === 'plan' ? 'plan' : 'bypassPermissions')
  }, [bot.id, bot.name, bot.purpose, bot.permissionMode])

  const applyBot = (updated: BotProfile): void => {
    setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
  }

  const refreshWorkspaces = async (): Promise<void> => {
    setAgentWorkspaces(await window.electronAPI.listAgentWorkspaces())
  }

  const saveBasic = async (): Promise<void> => {
    setSavingBasic(true)
    try {
      const updated = await window.electronAPI.updateBot({ id: bot.id, name, purpose })
      applyBot(updated)
      toast.success(t('bots.general.basicSaved'))
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setSavingBasic(false)
    }
  }

  const saveLaunch = async (nextPermission: 'bypassPermissions' | 'plan'): Promise<void> => {
    setPermissionMode(nextPermission)
    setSavingLaunch(true)
    try {
      const updated = await window.electronAPI.updateBot({ id: bot.id, permissionMode: nextPermission })
      applyBot(updated)
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setSavingLaunch(false)
    }
  }

  const saveDefaultModel = async (channelId: string, modelId: string): Promise<void> => {
    setSavingLaunch(true)
    try {
      const updated = await window.electronAPI.updateBot({ id: bot.id, channelId, modelId })
      applyBot(updated)
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setSavingLaunch(false)
    }
  }

  const onAvatarChange = async (next: BotAvatar, pending?: PendingAvatarImage): Promise<void> => {
    setUploadingAvatar(true)
    try {
      const updated = pending
        ? await window.electronAPI.uploadBotAvatar(bot.id, pending.base64, pending.extension)
        : await window.electronAPI.updateBot({ id: bot.id, avatar: next })
      applyBot(updated)
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setUploadingAvatar(false)
    }
  }

  const bindProjectFolder = async (): Promise<void> => {
    const folder = await window.electronAPI.openFolderDialog()
    if (!folder?.path) return
    setProjectBusy(true)
    try {
      const updated = await window.electronAPI.updateBot({ id: bot.id, projectRootPath: folder.path })
      applyBot(updated)
      await refreshWorkspaces()
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setProjectBusy(false)
    }
  }

  const clearProjectFolder = async (): Promise<void> => {
    setProjectBusy(true)
    try {
      const updated = await window.electronAPI.updateBot({ id: bot.id, projectRootPath: null })
      applyBot(updated)
      await refreshWorkspaces()
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setProjectBusy(false)
    }
  }

  const confirmDelete = async (): Promise<void> => {
    setDeleting(true)
    try {
      await window.electronAPI.deleteBot({ id: bot.id, deleteWorkspaceFiles: deleteFiles })
      setDeleteOpen(false)
      setSelectedBotId(null)
      const remaining = await window.electronAPI.listAgentWorkspaces()
      setAgentWorkspaces(remaining)
      // 若当前全局项目指向刚删除的 Bot 工作区，回退到普通默认项目并持久化
      if (store.get(currentAgentWorkspaceIdAtom) === bot.homeWorkspaceId) {
        const fallbackId = resolveNonBotFallbackWorkspaceId(remaining, null)
        setCurrentWorkspaceId(fallbackId)
        await window.electronAPI.updateSettings({ agentWorkspaceId: fallbackId ?? undefined }).catch(console.error)
      }
      setAgentSessions(await window.electronAPI.listAgentSessions())
    } catch (err) {
      toast.error(translateBotError(err, t))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* 基本资料 */}
      <section className="space-y-4 rounded-xl border border-border/60 bg-card p-4">
        <h3 className="text-sm font-semibold">{t('bots.general.basicTitle')}</h3>
        <div className="space-y-2">
          <Label>{t('bots.general.avatarLabel')}</Label>
          <BotAvatarPicker
            name={name}
            botId={bot.id}
            cacheKey={bot.updatedAt}
            value={bot.avatar}
            onChange={(next, img) => void onAvatarChange(next, img)}
          />
          {uploadingAvatar && <Loader2 size={14} className="animate-spin text-muted-foreground" />}
        </div>
        <div className="space-y-2">
          <Label htmlFor={`bot-name-${bot.id}`}>{t('bots.general.nameLabel')}</Label>
          <Input id={`bot-name-${bot.id}`} value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`bot-purpose-${bot.id}`}>{t('bots.general.purposeLabel')}</Label>
          <Textarea
            id={`bot-purpose-${bot.id}`}
            value={purpose}
            maxLength={500}
            rows={3}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </div>
        <div className="flex justify-end">
          <Button size="sm" disabled={savingBasic || !name.trim()} onClick={() => void saveBasic()}>
            {savingBasic && <Loader2 size={13} className="mr-1.5 animate-spin" />}
            {t('bots.general.saveBasic')}
          </Button>
        </div>
      </section>

      {/* 默认运行配置 */}
      <section className="space-y-4 rounded-xl border border-border/60 bg-card p-4">
        <h3 className="text-sm font-semibold">{t('bots.general.modelTitle')}</h3>
        <div className="space-y-2">
          <Label>{t('bots.general.modelLabel')}</Label>
          <ModelSelector
            externalSelectedModel={bot.channelId && bot.modelId ? { channelId: bot.channelId, modelId: bot.modelId } : null}
            showChannelInTrigger
            onModelSelect={(opt) => void saveDefaultModel(opt.channelId, opt.modelId)}
          />
          <p className="text-xs text-muted-foreground">{t('bots.general.modelHint')}</p>
        </div>
        <div className="space-y-2">
          <Label>{t('bots.general.permissionLabel')}</Label>
          <Select value={permissionMode} onValueChange={(v) => void saveLaunch(v as 'bypassPermissions' | 'plan')} disabled={savingLaunch}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="bypassPermissions">{t('bots.general.permissionBypass')}</SelectItem>
              <SelectItem value="plan">{t('bots.general.permissionPlan')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </section>

      {/* 绑定项目目录 */}
      <section className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
        <h3 className="text-sm font-semibold">{t('bots.general.projectTitle')}</h3>
        <p className="text-xs text-muted-foreground leading-relaxed">{t('bots.general.projectHint')}</p>
        <div className="rounded-lg bg-muted/30 px-3 py-2 text-xs font-mono break-all">
          {homeWorkspace?.projectRootPath ?? t('bots.general.unboundText')}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={projectBusy} onClick={() => void bindProjectFolder()}>
            <FolderOpen size={13} className="mr-1.5" />
            {t('bots.general.changeFolder')}
          </Button>
          {homeWorkspace?.projectRootPath && (
            <Button size="sm" variant="ghost" disabled={projectBusy} onClick={() => void clearProjectFolder()}>
              {t('bots.general.clearFolder')}
            </Button>
          )}
        </div>
      </section>

      {/* 危险操作 */}
      <section className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/[0.03] p-4">
        <h3 className="text-sm font-semibold text-destructive">{t('bots.general.dangerTitle')}</h3>
        <div>
          <Button variant="destructive" size="sm" onClick={() => { setDeleteFiles(false); setDeleteOpen(true) }}>
            {t('bots.general.deleteBtn')}
          </Button>
        </div>
      </section>

      <AlertDialog open={deleteOpen} onOpenChange={(v) => { if (!deleting) setDeleteOpen(v) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('bots.general.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('bots.general.deleteDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2.5 rounded-lg border border-border p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={deleteFiles}
              onChange={(e) => setDeleteFiles(e.target.checked)}
              className="mt-0.5 size-4 accent-primary"
            />
            <span>{t('bots.general.deleteFilesCheckbox')}</span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('bots.general.cancelBtn')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => { e.preventDefault(); void confirmDelete() }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? t('common.saving') : t('bots.general.confirmDeleteBtn')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
