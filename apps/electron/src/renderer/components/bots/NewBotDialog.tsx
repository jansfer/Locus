import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ChevronDown, ChevronRight, FolderOpen, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { BOT_BUILTIN_TEMPLATES, validateBotName } from '@proma/shared'
import type { BotAvatar, BotBuiltinTemplate } from '@proma/shared'
import { useT } from '@/i18n'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ModelSelector } from '@/components/chat/ModelSelector'
import { agentChannelIdAtom, agentModelIdAtom } from '@/atoms/agent-atoms'
import { botsAtom, newBotDialogOpenAtom, selectedBotIdAtom } from '@/atoms/bot-atoms'
import { useBotNavigation } from '@/hooks/useBotNavigation'
import { translateBotError } from '@/lib/bot-error'
import { cn } from '@/lib/utils'
import { BotAvatarView } from './BotAvatarView'
import { BotAvatarPicker, type PendingAvatarImage } from './BotAvatarPicker'

export function NewBotDialog(): React.ReactElement {
  const t = useT()
  const [open, setOpen] = useAtom(newBotDialogOpenAtom)
  const bots = useAtomValue(botsAtom)
  const defaultChannelId = useAtomValue(agentChannelIdAtom)
  const defaultModelId = useAtomValue(agentModelIdAtom)
  const setSelectedBotId = useSetAtom(selectedBotIdAtom)
  const { openBotHomeChat } = useBotNavigation()

  const [mode, setMode] = React.useState<'blank' | 'template'>('blank')
  const [templateId, setTemplateId] = React.useState<string | null>(null)
  const [name, setName] = React.useState('')
  const [purpose, setPurpose] = React.useState('')
  const [avatar, setAvatar] = React.useState<BotAvatar>({ kind: 'preset', presetId: 'brand' })
  const [pendingImage, setPendingImage] = React.useState<PendingAvatarImage | null>(null)
  const [channelId, setChannelId] = React.useState(defaultChannelId ?? '')
  const [modelId, setModelId] = React.useState(defaultModelId ?? '')
  const [permissionMode, setPermissionMode] = React.useState<'bypassPermissions' | 'plan'>('bypassPermissions')
  const [projectRootPath, setProjectRootPath] = React.useState('')
  const [showAdvanced, setShowAdvanced] = React.useState(false)
  const [creating, setCreating] = React.useState(false)
  const [errorText, setErrorText] = React.useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = React.useState(false)

  React.useEffect(() => {
    if (!open) return
    setMode('blank')
    setTemplateId(null)
    setName('')
    setPurpose('')
    setAvatar({ kind: 'preset', presetId: 'brand' })
    setPendingImage(null)
    setChannelId(defaultChannelId ?? '')
    setModelId(defaultModelId ?? '')
    setPermissionMode('bypassPermissions')
    setProjectRootPath('')
    setShowAdvanced(false)
    setErrorText(null)
  }, [open, defaultChannelId, defaultModelId])

  const isDirty = Boolean(name.trim() || purpose.trim() || projectRootPath || templateId || pendingImage || avatar.kind !== 'preset')

  const requestClose = (next: boolean): void => {
    if (creating) return
    if (!next && isDirty) {
      setConfirmDiscard(true)
      return
    }
    setOpen(next)
  }

  const applyTemplate = (tpl: BotBuiltinTemplate | null): void => {
    setTemplateId(tpl?.id ?? null)
    setName(tpl?.name ?? '')
    setPurpose(tpl?.purpose ?? '')
    setAvatar(tpl?.avatar ?? { kind: 'preset', presetId: 'brand' })
    setPendingImage(null)
    setErrorText(null)
  }

  const pickFolder = async (): Promise<void> => {
    const res = await window.electronAPI.openFolderDialog()
    if (res?.path) setProjectRootPath(res.path)
  }

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setErrorText(null)
    try {
      validateBotName(name, bots)
    } catch (err) {
      setErrorText(translateBotError(err, t))
      return
    }

    setCreating(true)
    try {
      const tpl = BOT_BUILTIN_TEMPLATES.find((x) => x.id === templateId)
      const initialAvatar: BotAvatar = avatar.kind === 'image' && pendingImage
        ? { kind: 'initials', color: '#5B7C99' }
        : avatar
      const created = await window.electronAPI.createBot({
        name: name.trim(),
        purpose: purpose.trim(),
        avatar: initialAvatar,
        ...(channelId ? { channelId } : {}),
        ...(modelId ? { modelId } : {}),
        permissionMode,
        ...(projectRootPath ? { projectRootPath } : {}),
        ...(tpl ? { templateId: tpl.id, soul: tpl.soul } : {}),
      })

      let finalBot = created
      if (avatar.kind === 'image' && pendingImage) {
        try {
          finalBot = await window.electronAPI.uploadBotAvatar(created.id, pendingImage.base64, pendingImage.extension)
        } catch (uploadErr) {
          console.warn('[Bots] 头像上传失败，已保留默认头像:', uploadErr)
          toast.error(translateBotError(uploadErr, t))
        }
      }

      setOpen(false)
      setSelectedBotId(finalBot.id)
      await openBotHomeChat(finalBot)
    } catch (err) {
      setErrorText(translateBotError(err, t))
    } finally {
      setCreating(false)
    }
  }

  const selectedTemplate = BOT_BUILTIN_TEMPLATES.find((x) => x.id === templateId) ?? null

  return (
    <>
      <Dialog open={open} onOpenChange={requestClose}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('bots.dialog.title')}</DialogTitle>
            <DialogDescription>{t('bots.dialog.desc')}</DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {/* 模式切换 */}
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={mode === 'blank' ? 'default' : 'outline'}
                onClick={() => { setMode('blank'); applyTemplate(null) }}
              >
                {t('bots.dialog.blank')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mode === 'template' ? 'default' : 'outline'}
                onClick={() => { setMode('template'); if (!templateId) applyTemplate(BOT_BUILTIN_TEMPLATES[0]!) }}
              >
                {t('bots.dialog.templates')}
              </Button>
            </div>

            {mode === 'template' && (
              <div className="space-y-2">
                <Label>{t('bots.dialog.chooseTemplate')}</Label>
                <div className="grid grid-cols-2 gap-2">
                  {BOT_BUILTIN_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      className={cn(
                        'flex flex-col gap-2 rounded-xl border p-3 text-left transition-colors',
                        templateId === tpl.id ? 'border-primary bg-primary/[0.06] ring-1 ring-primary' : 'border-border hover:bg-muted/60',
                      )}
                    >
                      <div className="flex items-center gap-2.5">
                        <BotAvatarView avatar={tpl.avatar} name={tpl.name} size={30} />
                        <span className="font-medium text-sm">{tpl.name}</span>
                      </div>
                      <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">{tpl.purpose}</p>
                      <p className="text-[11px] text-muted-foreground/80 line-clamp-1">{tpl.soulHighlights}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 头像 */}
            <div className="space-y-2">
              <Label>{t('bots.dialog.avatarLabel')}</Label>
              <BotAvatarPicker
                name={name}
                value={avatar}
                previewUrl={pendingImage?.previewUrl ?? null}
                onChange={(next, img) => {
                  setAvatar(next)
                  if (!img) setPendingImage(null)
                  else setPendingImage(img)
                }}
              />
            </div>

            {/* 名称 */}
            <div className="space-y-2">
              <Label htmlFor="new-bot-name">{t('bots.dialog.nameLabel')} *</Label>
              <Input
                id="new-bot-name"
                value={name}
                maxLength={64}
                placeholder={t('bots.dialog.namePlaceholder')}
                onChange={(e) => { setName(e.target.value); setErrorText(null) }}
                autoFocus
              />
            </div>

            {/* 职责 */}
            <div className="space-y-2">
              <Label htmlFor="new-bot-purpose">{t('bots.dialog.purposeLabel')}</Label>
              <Textarea
                id="new-bot-purpose"
                rows={3}
                maxLength={500}
                value={purpose}
                placeholder={t('bots.dialog.purposePlaceholder')}
                onChange={(e) => setPurpose(e.target.value)}
              />
            </div>

            {/* 高级默认配置折叠 */}
            <div className="rounded-xl border border-border/60">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex w-full items-center justify-between px-3 py-2.5 text-sm font-medium hover:bg-muted/40 rounded-xl"
              >
                <span>{t('bots.dialog.advancedRun')}</span>
                {showAdvanced ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {showAdvanced && (
                <div className="space-y-4 border-t border-border/60 p-3">
                  <div className="space-y-2">
                    <Label>{t('bots.dialog.modelLabel')}</Label>
                    <ModelSelector
                      externalSelectedModel={channelId && modelId ? { channelId, modelId } : null}
                      showChannelInTrigger
                      onModelSelect={(opt) => { setChannelId(opt.channelId); setModelId(opt.modelId) }}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>{t('bots.dialog.permissionLabel')}</Label>
                    <Select value={permissionMode} onValueChange={(v) => setPermissionMode(v as 'bypassPermissions' | 'plan')}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="bypassPermissions">{t('bots.dialog.permissionBypass')}</SelectItem>
                        <SelectItem value="plan">{t('bots.dialog.permissionPlan')}</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground leading-relaxed">{t('bots.dialog.permissionHint')}</p>
                  </div>
                  <div className="space-y-2">
                    <Label>{t('bots.dialog.projectLabel')}</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        readOnly
                        value={projectRootPath}
                        placeholder={t('bots.general.unboundText')}
                        className="text-xs"
                      />
                      <Button type="button" variant="outline" size="sm" onClick={() => void pickFolder()}>
                        <FolderOpen size={14} className="mr-1" />
                        {t('bots.dialog.chooseFolder')}
                      </Button>
                      {projectRootPath && (
                        <Button type="button" variant="ghost" size="sm" onClick={() => setProjectRootPath('')}>
                          {t('bots.dialog.clear')}
                        </Button>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">{t('bots.dialog.projectHint')}</p>
                  </div>
                </div>
              )}
            </div>

            {errorText && <p className="text-sm text-destructive">{errorText}</p>}
            {selectedTemplate && !name.trim() && <p className="text-xs text-muted-foreground">{selectedTemplate.name}</p>}

            <DialogFooter>
              <Button type="button" variant="outline" disabled={creating} onClick={() => requestClose(false)}>
                {t('bots.common.cancel')}
              </Button>
              <Button type="submit" disabled={creating}>
                {creating && <Loader2 size={14} className="mr-1.5 animate-spin" />}
                {creating ? t('bots.dialog.creating') : t('bots.dialog.createBtn')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('bots.discard.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('bots.discard.desc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('bots.common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setConfirmDiscard(false); setOpen(false) }}>
              {t('bots.discard.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
