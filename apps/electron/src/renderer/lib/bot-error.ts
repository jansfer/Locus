import type { MessageKey } from '@/i18n'

const ERROR_KEY_MAP = {
  bot_name_invalid: 'bots.errors.bot_name_invalid',
  bot_name_taken: 'bots.errors.bot_name_taken',
  bot_purpose_too_long: 'bots.errors.bot_purpose_too_long',
  bot_soul_too_long: 'bots.errors.bot_soul_too_long',
  bot_soul_conflict: 'bots.errors.bot_soul_conflict',
  bot_not_found: 'bots.errors.bot_not_found',
  bot_workspace_unsafe: 'bots.errors.bot_workspace_unsafe',
  feishu_app_already_bound: 'bots.errors.feishu_app_already_bound',
  feishu_bot_not_found: 'bots.errors.feishu_bot_not_found',
} as const satisfies Record<string, MessageKey>

/** 把主进程抛出的带错误码前缀的错误映射成当前语言文案 */
export function translateBotError(error: unknown, t: (key: MessageKey) => string): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  for (const [code, key] of Object.entries(ERROR_KEY_MAP)) {
    if (raw.includes(code)) return t(key)
  }
  return raw || t('bots.errors.generic')
}
