import * as React from 'react'
import type { BotAvatar } from '@proma/shared'
import { cn } from '@/lib/utils'
import presetBrand from '@/assets/bots/locus-logos/locus-brand.png'
import presetBlack from '@/assets/bots/locus-logos/locus-black.png'
import presetTransparent from '@/assets/bots/locus-logos/locus-transparent.png'
import presetWhite from '@/assets/bots/locus-logos/locus-white.png'

export const PRESET_LOGOS: Record<'brand' | 'black' | 'transparent' | 'white', string> = {
  brand: presetBrand,
  black: presetBlack,
  transparent: presetTransparent,
  white: presetWhite,
}

interface BotAvatarViewProps {
  avatar: BotAvatar
  name: string
  /** 自定义上传头像时用于拉取图片数据的 Bot id */
  botId?: string
  /** 缓存失效键（头像更新后刷新 dataURL） */
  cacheKey?: number
  /** 新建对话框中尚未上传的本地预览图 */
  previewUrl?: string | null
  size?: number
  className?: string
}

export function BotAvatarView({
  avatar,
  name,
  botId,
  cacheKey,
  previewUrl,
  size = 32,
  className,
}: BotAvatarViewProps): React.ReactElement {
  const [imageSrc, setImageSrc] = React.useState<string | null>(previewUrl ?? null)

  React.useEffect(() => {
    if (previewUrl) {
      setImageSrc(previewUrl)
      return
    }
    if (avatar.kind !== 'image' || !botId) {
      setImageSrc(null)
      return
    }
    let cancelled = false
    window.electronAPI.getBotAvatarDataUrl(botId)
      .then((src) => { if (!cancelled) setImageSrc(src) })
      .catch(() => { if (!cancelled) setImageSrc(null) })
    return () => { cancelled = true }
  }, [avatar.kind, botId, cacheKey, previewUrl])

  const style: React.CSSProperties = { width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.44)) }

  if (avatar.kind === 'image' && imageSrc) {
    return (
      <img
        src={imageSrc}
        alt={name}
        style={style}
        className={cn('shrink-0 rounded-xl object-cover bg-muted', className)}
      />
    )
  }

  if (avatar.kind === 'initials') {
    return (
      <div
        style={{ ...style, backgroundColor: avatar.color || '#5B7C99' }}
        className={cn('flex shrink-0 items-center justify-center rounded-xl font-semibold text-white select-none', className)}
        aria-hidden
      >
        {name.trim().slice(0, 1).toUpperCase() || 'B'}
      </div>
    )
  }

  const presetId = avatar.presetId ?? 'brand'
  const src = PRESET_LOGOS[presetId] ?? presetBrand
  return (
    <div
      style={style}
      className={cn('flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted/70 border border-border/50', className)}
    >
      <img
        src={src}
        alt={name}
        style={{ width: Math.round(size * 0.76), height: Math.round(size * 0.76) }}
        className={cn('object-contain', presetId === 'white' && 'rounded-sm bg-neutral-700 p-0.5')}
      />
    </div>
  )
}
