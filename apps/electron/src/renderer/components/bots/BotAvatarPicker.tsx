import * as React from 'react'
import { Upload } from 'lucide-react'
import type { BotAvatar } from '@proma/shared'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { BotAvatarView, PRESET_LOGOS } from './BotAvatarView'

export interface PendingAvatarImage {
  base64: string
  extension: 'png' | 'jpg' | 'jpeg' | 'webp'
  previewUrl: string
}

interface BotAvatarPickerProps {
  name: string
  botId?: string
  cacheKey?: number
  value: BotAvatar
  onChange: (next: BotAvatar, pendingImage?: PendingAvatarImage) => void
  previewUrl?: string | null
}

const INITIALS_COLORS = ['#5B7C99', '#C67B5C', '#5C8D6B', '#7C6BC4', '#B5668A', '#3A7D8C']

async function readFileAsBase64(file: File): Promise<{ base64: string; extension: PendingAvatarImage['extension'] } | null> {
  if (file.size > 15 * 1024 * 1024) return null
  const extMap: Record<string, PendingAvatarImage['extension']> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
  }
  const extension = extMap[file.type]
  if (!extension) return null
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return { base64: btoa(binary), extension }
}

export function BotAvatarPicker({ name, botId, cacheKey, value, onChange, previewUrl }: BotAvatarPickerProps): React.ReactElement {
  const t = useT()
  const fileInputRef = React.useRef<HTMLInputElement>(null)
  const [uploadError, setUploadError] = React.useState<string | null>(null)
  const [preview, setPreview] = React.useState<string | null>(previewUrl ?? null)

  React.useEffect(() => {
    if (value.kind !== 'image' || !preview) setPreview(null)
  }, [value.kind, preview])

  const handleFile = async (file: File | undefined): Promise<void> => {
    setUploadError(null)
    if (!file) return
    const parsed = await readFileAsBase64(file)
    if (!parsed) {
      setUploadError(t('bots.dialog.uploadHint'))
      return
    }
    const dataUrl = `data:image/${parsed.extension === 'jpg' ? 'jpeg' : parsed.extension};base64,${parsed.base64}`
    setPreview(dataUrl)
    onChange(
      { kind: 'image' },
      { base64: parsed.base64, extension: parsed.extension, previewUrl: dataUrl },
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-4">
        <BotAvatarView
          avatar={value}
          name={name}
          botId={botId}
          cacheKey={cacheKey}
          previewUrl={preview}
          size={64}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['brand', 'black', 'transparent', 'white'] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-label={`${t('bots.dialog.presetTab')} ${id}`}
                onClick={() => { setPreview(null); onChange({ kind: 'preset', presetId: id }) }}
                className={cn(
                  'size-11 rounded-xl border p-1.5 transition-colors',
                  value.kind === 'preset' && value.presetId === id
                    ? 'border-primary bg-primary/10 ring-1 ring-primary'
                    : 'border-border hover:bg-muted',
                )}
              >
                <img
                  src={PRESET_LOGOS[id]}
                  alt=""
                  className={cn('size-full object-contain', id === 'white' && 'rounded bg-neutral-700 p-0.5')}
                />
              </button>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-11 ml-auto"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} className="mr-1.5" />
              {t('bots.dialog.uploadBtn')}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {INITIALS_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`${t('bots.dialog.colorLabel')} ${color}`}
                onClick={() => { setPreview(null); onChange({ kind: 'initials', color }) }}
                className={cn(
                  'flex size-7 items-center justify-center rounded-lg text-xs font-semibold text-white transition-transform',
                  value.kind === 'initials' && value.color === color && 'ring-2 ring-ring ring-offset-2 ring-offset-background scale-105',
                )}
                style={{ backgroundColor: color }}
              >
                {name.trim().slice(0, 1).toUpperCase() || 'B'}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t('bots.dialog.uploadHint')}</p>
          {uploadError && <p className="text-xs text-destructive">{uploadError}</p>}
        </div>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          void handleFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />
    </div>
  )
}
