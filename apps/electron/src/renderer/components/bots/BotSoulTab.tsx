import * as React from 'react'
import { useAtomValue } from 'jotai'
import { FolderOpen, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import type { BotProfile } from '@proma/shared'
import { useT } from '@/i18n'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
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
import { agentWorkspacesAtom } from '@/atoms/agent-atoms'
import { translateBotError } from '@/lib/bot-error'

export function BotSoulTab({ bot }: { bot: BotProfile }): React.ReactElement {
  const t = useT()
  const workspaces = useAtomValue(agentWorkspacesAtom)
  const workspaceSlug = workspaces.find((w) => w.id === bot.homeWorkspaceId)?.slug

  const [content, setContent] = React.useState('')
  const [savedContent, setSavedContent] = React.useState('')
  const [soulPath, setSoulPath] = React.useState('')
  const [isStarter, setIsStarter] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [viewMode, setViewMode] = React.useState<'edit' | 'preview'>('edit')
  const [conflictOpen, setConflictOpen] = React.useState(false)

  const [memoryText, setMemoryText] = React.useState('')
  const [savedMemory, setSavedMemory] = React.useState('')
  const [memorySize, setMemorySize] = React.useState(0)
  const [memorySaving, setMemorySaving] = React.useState(false)
  const [memoryConflictOpen, setMemoryConflictOpen] = React.useState(false)

  const loadSoul = React.useCallback(async (): Promise<void> => {
    const res = await window.electronAPI.getBotSoul(bot.id)
    setContent(res.content)
    setSavedContent(res.content)
    setSoulPath(res.soulPath)
    setIsStarter(res.isStarter)
  }, [bot.id])

  const loadMemory = React.useCallback(async (): Promise<void> => {
    if (!workspaceSlug) return
    try {
      const res = await window.electronAPI.readWorkspaceAutoMemoryFile(workspaceSlug, 'MEMORY.md')
      const text = res.content ?? ''
      setMemoryText(text)
      setSavedMemory(text)
      setMemorySize(res.size)
    } catch (error) {
      console.warn('[Bots] 读取记忆索引失败:', error)
    }
  }, [workspaceSlug])

  React.useEffect(() => {
    setLoading(true)
    Promise.all([loadSoul(), loadMemory()])
      .catch((err: unknown) => toast.error(translateBotError(err, t)))
      .finally(() => setLoading(false))
  }, [loadSoul, loadMemory, t])

  const saveSoul = async (forceOverwrite: boolean): Promise<void> => {
    setSaving(true)
    try {
      const res = await window.electronAPI.saveBotSoul(
        bot.id,
        content,
        forceOverwrite ? undefined : savedContent,
      )
      setSavedContent(res.content)
      setContent(res.content)
      setIsStarter(res.isStarter)
      setConflictOpen(false)
      toast.success(t('bots.soul.saveSuccess'))
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      if (msg.includes('bot_soul_conflict')) setConflictOpen(true)
      else toast.error(translateBotError(err, t))
    } finally {
      setSaving(false)
    }
  }

  const saveMemory = async (forceOverwrite = false): Promise<void> => {
    if (!workspaceSlug) return
    setMemorySaving(true)
    try {
      await window.electronAPI.writeWorkspaceAutoMemoryFile(
        workspaceSlug,
        'MEMORY.md',
        memoryText,
        forceOverwrite ? undefined : savedMemory,
      )
      setMemoryConflictOpen(false)
      await loadMemory()
      toast.success(t('bots.soul.memorySaveSuccess'))
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      // 冲突或其他失败均保留用户当前草稿，不覆盖丢失
      if (msg.includes('文件已被外部更新')) setMemoryConflictOpen(true)
      else toast.error(msg)
    } finally {
      setMemorySaving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  const soulDirty = content !== savedContent
  const memoryDirty = memoryText !== savedMemory

  return (
    <div className="space-y-6">
      {/* SOUL.md */}
      <section className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t('bots.soul.soulTitle')}</h3>
          <div className="flex items-center gap-2">
            {soulDirty && <span className="text-xs text-amber-600 dark:text-amber-400">{t('bots.soul.unsavedDot')}</span>}
            <div className="flex rounded-lg border border-border p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('edit')}
                className={`rounded-md px-2 py-1 text-xs ${viewMode === 'edit' ? 'bg-muted font-medium' : 'text-muted-foreground'}`}
              >
                {t('bots.soul.editTab')}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`rounded-md px-2 py-1 text-xs ${viewMode === 'preview' ? 'bg-muted font-medium' : 'text-muted-foreground'}`}
              >
                {t('bots.soul.previewTab')}
              </button>
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">{t('bots.soul.soulDesc')}</p>
        {isStarter && (
          <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
            {t('bots.soul.starterNotice')}
          </p>
        )}
        {viewMode === 'edit' ? (
          <Textarea
            value={content}
            rows={14}
            spellCheck={false}
            onChange={(e) => setContent(e.target.value)}
            className="font-mono text-xs leading-relaxed"
          />
        ) : (
          <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-3 font-mono text-xs leading-relaxed m-0">
            {content}
          </pre>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {soulPath && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void window.electronAPI.showInFolder(soulPath)}
            >
              <FolderOpen size={13} className="mr-1.5" />
              {t('bots.soul.showInFolder')}
            </Button>
          )}
          <Button size="sm" disabled={!soulDirty || saving} onClick={() => void saveSoul(false)}>
            {saving && <Loader2 size={13} className="mr-1.5 animate-spin" />}
            {saving ? t('bots.soul.saving') : t('bots.soul.saveBtn')}
          </Button>
        </div>
      </section>

      {/* MEMORY.md */}
      <section className="space-y-3 rounded-xl border border-border/60 bg-card p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">{t('bots.soul.memoryTitle')}</h3>
          <Button size="sm" variant="ghost" className="h-7" onClick={() => void loadMemory()}>
            <RefreshCw size={12} className="mr-1" />
            {t('bots.soul.memoryLoadBtn')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">{t('bots.soul.memoryDesc')}</p>
        {memorySize === 0 && !memoryText && (
          <p className="text-xs text-muted-foreground/80 italic">{t('bots.soul.memoryMissing')}</p>
        )}
        <Textarea
          value={memoryText}
          rows={7}
          spellCheck={false}
          placeholder="# Memory"
          onChange={(e) => setMemoryText(e.target.value)}
          className="font-mono text-xs leading-relaxed"
        />
        <div className="flex justify-end">
          <Button size="sm" variant="outline" disabled={!memoryDirty || memorySaving || !workspaceSlug} onClick={() => void saveMemory(false)}>
            {memorySaving && <Loader2 size={13} className="mr-1.5 animate-spin" />}
            {t('bots.soul.memorySaveBtn')}
          </Button>
        </div>
      </section>

      <AlertDialog open={conflictOpen} onOpenChange={setConflictOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('bots.soul.conflictTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('bots.soul.conflictDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => { setConflictOpen(false); void loadSoul() }}>
              {t('bots.soul.reloadBtn')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void saveSoul(true)}>
              {t('bots.soul.overwriteBtn')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={memoryConflictOpen} onOpenChange={setMemoryConflictOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('bots.soul.conflictTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('bots.soul.conflictDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => { setMemoryConflictOpen(false); void loadMemory() }}>
              {t('bots.soul.reloadBtn')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void saveMemory(true) }}>
              {t('bots.soul.overwriteBtn')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
