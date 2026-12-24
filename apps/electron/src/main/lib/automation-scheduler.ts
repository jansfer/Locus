/**
 * 定时任务（Automation）调度器
 *
 * 核心设计（见 .context/plan/automation-feature.md）：
 * - 用「下次触发时间戳 + 短 tick 轮询」而非长 setInterval，避免系统休眠导致的定时器漂移
 * - 子会话归属按 sessionMode 决定：
 *     · daily（默认）：同一自然日内的触发复用同一个子会话，跨日自动新建（兼顾上下文连续性与成本控制）。
 *       叠加安全阀：同日若上次会话上下文占用率已达 DAILY_CONTEXT_ROLLOVER_THRESHOLD，本次也主动新建，
 *       避免运行刚开始就触发 SDK 自动压缩。
 *     · reuse：始终复用同一个子会话（用户主动选择，长期 token 成本由用户承担）
 * - 强制 bypassPermissions，否则无人值守时写操作会因权限弹窗永久阻塞
 * - 来源会话/目标会话忙时跳过本轮，不排队堆积
 * - 连续失败达上限自动暂停
 * - 启动时恢复：退出期间过期的任务串行补跑一次（interval 仅限执行窗口内），再把 nextRunAt 推进到未来，避免重启雪崩触发
 */

import { BrowserWindow } from 'electron'
import {
  AUTOMATION_MAX_CONSECUTIVE_FAILURES,
  AUTOMATION_IPC_CHANNELS,
  AUTOMATION_DEFAULT_SESSION_MODE,
  type Automation,
  type AutomationRun,
} from '@proma/shared'
import {
  listAutomations,
  getAutomation,
  appendRun,
  updateAutomation,
  setNextRunAt,
  setLastSessionId,
  computeNextRunAt,
} from './automation-manager'
import { createAgentSession, updateAgentSessionMeta, getAgentSessionMeta } from './agent-session-manager'
import { getSessionContextUsageRatio } from './agent-session-usage'
import { runAgentHeadless, isAgentSessionActive } from './agent-service'
import { notifyAutomationRunFinished } from './automation-notification-service'
import { planStartupCatchUps } from './automation-catch-up'
import { botProfileManager } from './bot-service'
import {
  canReuseAutomationSessionForBot,
  resolveAutomationBotRunTarget,
} from './bot-automation-target'

/** tick 周期：每 30s 检查一次到期任务（短轮询，抗休眠漂移） */
const TICK_INTERVAL_MS = 30_000

/** 单次任务执行的超时上限：2 小时。超时后强制标记为 error 并释放 runningAutomations 槽位 */
const RUN_TIMEOUT_MS = 2 * 60 * 60 * 1000

/** 启动补跑：首个任务延迟启动，给窗口与 Bridge 初始化让路 */
const CATCH_UP_FIRST_DELAY_MS = 5_000

/** 启动补跑：上一个任务结束后，再等这么久才启动下一个（保持单并发） */
const CATCH_UP_BETWEEN_RUNS_MS = 3_000

/**
 * daily 模式下的上下文占用率切换阈值。
 * 当同日复用的会话上下文占用 ≥ 此值时，本次自动新建会话。
 * 留出与 SDK 自动压缩阈值（约 77.5%）的安全余量，避免本次运行刚开始就被压缩。
 */
const DAILY_CONTEXT_ROLLOVER_THRESHOLD = 0.7

/**
 * 判断两个时间戳是否落在同一个本地自然日。
 * 用 new Date().getFullYear/Month/Date 直接取本地时区年月日，避免引入时区库或字符串解析。
 */
function isSameLocalDay(a: number, b: number): boolean {
  const da = new Date(a)
  const db = new Date(b)
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  )
}

import { currentLocaleTag, formatDate, t } from '../../i18n'

function formatWeekdays(days?: number[]): string {
  const normalized = [...new Set(days ?? [])].sort((a, b) => a - b)
  if (normalized.length === 0) return t('automation.schedule.everyday')
  if (normalized.join(',') === '1,2,3,4,5') return t('automation.schedule.workdays')
  if (normalized.join(',') === '0,6') return t('automation.schedule.weekend')
  // 星期名用 Intl 按当前语言生成，避免在词典里维护数组。
  const base = new Date(2024, 0, 7) // 2024-01-07 是周日
  const formatter = new Intl.DateTimeFormat(currentLocaleTag(), { weekday: 'short' })
  return normalized.map((day) => formatter.format(new Date(base.getTime() + day * 86_400_000))).join('、')
}

function formatScheduleLabel(a: Automation): string {
  if (a.scheduleType === 'once') {
    const when = a.scheduledAt
      ? formatDate(a.scheduledAt, {
          month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
        })
      : t('automation.schedule.unspecifiedTime')
    return t('automation.schedule.once', { when })
  }
  if (a.scheduleType === 'daily') return t('automation.schedule.daily', { time: a.timeOfDay ?? '09:00' })
  if (a.scheduleType === 'weekly') {
    // 2024-01-07 是周日；按偏移取对应星期的 Intl 本地名。
    const base = new Date(2024, 0, 7)
    const name = new Intl.DateTimeFormat(currentLocaleTag(), { weekday: 'short' }).format(new Date(base.getTime() + (a.dayOfWeek ?? 1) * 86_400_000))
    return t('automation.schedule.weekly', { name, time: a.timeOfDay ?? '09:00' })
  }
  if (a.scheduleType === 'monthly') return t('automation.schedule.monthly', { day: a.dayOfMonth ?? 1, time: a.timeOfDay ?? '09:00' })
  const min = a.intervalMinutes
  const intervalLabel = min < 60
    ? t('automation.schedule.interval', { n: min, unit: t('automation.schedule.unitMinutes') })
    : min < 1440
      ? t('automation.schedule.interval', { n: min / 60, unit: t('automation.schedule.unitHours') })
      : t('automation.schedule.interval', { n: min / 1440, unit: t('automation.schedule.unitDays') })
  const weekdayLabel = a.activeWeekdays && a.activeWeekdays.length > 0 ? `，${formatWeekdays(a.activeWeekdays)}` : ''
  const windowLabel = a.activeWindowStart && a.activeWindowEnd ? `，${a.activeWindowStart}–${a.activeWindowEnd}` : ''
  return `${intervalLabel}${weekdayLabel}${windowLabel}`
}

let tickTimer: NodeJS.Timeout | undefined
/** 正在执行中的 automation id 集合，防止同一任务重入 */
const runningAutomations = new Set<string>()

/** 补跑队列代号；停止调度器时递增，让仍在等待的队列失效 */
let catchUpQueueToken = 0
let catchUpWaitTimer: NodeJS.Timeout | undefined
let catchUpWaitResolve: ((alive: boolean) => void) | undefined
/** 已排队但尚未开始补跑的任务：tick 不得提前捡起来，保证补跑严格串行 */
const pendingCatchUpIds = new Set<string>()

/** 向所有渲染窗口广播任务列表变更，触发前端刷新 */
export function broadcastChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(AUTOMATION_IPC_CHANNELS.CHANGED)
    }
  }
}

/**
 * 执行一次定时任务：新建子会话 + headless 运行
 *
 * @param automation 任务定义
 * @param manual 是否手动「立即运行」（手动运行也走同一路径，但不影响调度计时由 appendRun 统一推进）
 * @param options.catchUp 是否为应用启动时对错过任务的补跑；仅用于运行记录标记
 */
export async function runAutomation(
  automation: Automation,
  manual = false,
  options: { catchUp?: boolean } = {},
): Promise<void> {
  const catchUp = options.catchUp === true
  if (runningAutomations.has(automation.id)) {
    console.log(`[定时任务] ${automation.name} 上一轮尚未结束，跳过本轮`)
    appendRun(automation.id, {
      runAt: Date.now(),
      sessionId: '',
      status: 'skipped',
      skipReason: '上一轮尚未结束',
      catchUp: catchUp || undefined,
    })
    broadcastChanged()
    return
  }

  runningAutomations.add(automation.id)
  const runAt = Date.now()

  try {
    // Bot 绑定解析：Bot 暂停/删除时跳过，正常运行时锁定 Bot 专属工作区与默认模型渠道
    const bot = automation.botId ? botProfileManager.getById(automation.botId) : undefined
    const botTarget = resolveAutomationBotRunTarget({
      botId: automation.botId,
      bot,
      channelId: automation.channelId,
      modelId: automation.modelId,
      workspaceId: automation.workspaceId,
    })
    if (botTarget.skip) {
      appendRun(automation.id, {
        runAt,
        sessionId: '',
        status: 'skipped',
        skipReason: botTarget.reason,
        catchUp: catchUp || undefined,
      })
      broadcastChanged()
      return
    }
    const effectiveWorkspaceId = botTarget.workspaceId ?? automation.workspaceId
    const effectiveChannelId = botTarget.channelId
    const effectiveModelId = botTarget.modelId
    // 根据 sessionMode 决定新建或复用子会话
    //  - reuse：lastSessionId 存在且会话还活着就复用，否则新建
    //  - daily：再叠加一层「同一自然日」+「上下文占用率 < 阈值」双重判断
    //    （基于 automation.lastRunAt 排除 skipped 运行；占用率读不到时按"未知"保守复用）
    const sessionMode = automation.sessionMode ?? AUTOMATION_DEFAULT_SESSION_MODE

    let reuseSessionId: string | undefined
    const lastSessionMeta = automation.lastSessionId ? getAgentSessionMeta(automation.lastSessionId) : undefined
    // 已被用户手动接管（毕业）的会话不再复用，强制新建，避免把定时任务消息注入用户的私人会话
    if (lastSessionMeta?.automationGraduated) {
      console.log(`[定时任务] ${automation.name} 上次会话已被用户接管，本次自动开新会话`)
    }
    if (
      automation.lastSessionId
      && lastSessionMeta
      && !lastSessionMeta.automationGraduated
      && canReuseAutomationSessionForBot(lastSessionMeta.botId, automation.botId, true)
    ) {
      if (lastSessionMeta.workspaceId !== effectiveWorkspaceId) {
        console.warn(`[定时任务] ${automation.name} 上次会话项目已变化，本次自动开新会话`)
      } else if (sessionMode === 'reuse') {
        reuseSessionId = automation.lastSessionId
      } else if (
        sessionMode === 'daily' &&
        automation.lastRunAt &&
        isSameLocalDay(automation.lastRunAt, runAt)
      ) {
        const usageRatio = getSessionContextUsageRatio(automation.lastSessionId)
        if (usageRatio === undefined || usageRatio < DAILY_CONTEXT_ROLLOVER_THRESHOLD) {
          reuseSessionId = automation.lastSessionId
        } else {
          console.log(
            `[定时任务] ${automation.name} 上下文占用 ${(usageRatio * 100).toFixed(1)}% 已达阈值 ${DAILY_CONTEXT_ROLLOVER_THRESHOLD * 100}%，本次自动开新会话`,
          )
        }
      }
    }

    let targetSessionId: string
    if (reuseSessionId) {
      targetSessionId = reuseSessionId
    } else {
      const created = createAgentSession(automation.name, effectiveChannelId, effectiveWorkspaceId, effectiveModelId)
      updateAgentSessionMeta(created.id, {
        sourceAutomationId: automation.id,
        ...(automation.botId ? { botId: automation.botId } : {}),
      })
      targetSessionId = created.id
      setLastSessionId(automation.id, created.id)
    }


    await new Promise<void>((resolveRun) => {
      let settled = false
      const finish = (status: 'success' | 'error', error?: string): void => {
        if (settled) return
        settled = true
        if (timeoutTimer) clearTimeout(timeoutTimer)
        const run: AutomationRun = {
          runAt,
          sessionId: targetSessionId,
          status,
          durationMs: Date.now() - runAt,
          error,
          catchUp: catchUp || undefined,
        }
        appendRun(automation.id, run)
        broadcastChanged()
        void notifyAutomationRunFinished({ automation, run }).catch((err) => {
          console.error(`[定时任务] 发送完成通知失败: ${automation.name}`, err)
        })
        // 失败退避：连续失败达上限自动暂停
        const latest = getAutomation(automation.id)
        if (
          latest &&
          latest.active &&
          (latest.consecutiveFailures ?? 0) >= AUTOMATION_MAX_CONSECUTIVE_FAILURES
        ) {
          updateAutomation({ id: automation.id, active: false })
          console.warn(`[定时任务] ${automation.name} 连续失败 ${latest.consecutiveFailures} 次，已自动暂停`)
          broadcastChanged()
        }
        resolveRun()
      }

      // 超时保护：防止 runAgentHeadless 永远不回调导致 automation 永久卡死
      const timeoutTimer = setTimeout(() => {
        finish('error', `执行超时（超过 ${RUN_TIMEOUT_MS / 3600_000} 小时）`)
        console.warn(`[定时任务] ${automation.name} 执行超时，强制结束`)
      }, RUN_TIMEOUT_MS)

      runAgentHeadless(
        {
          sessionId: targetSessionId,
          userMessage: automation.prompt + '\n<!--PROMA_SCHEDULED_RUN-->',
          automationContext: `这是 Locus 定时任务「${automation.name}」的自动执行（ID: ${automation.id}，${formatScheduleLabel(automation)}）。这本身就是定时任务，不要建议用户再创建定时任务。直接执行任务即可。如发现本任务连续失败、输出价值低、频率不合适或提示词不完整，可以使用 automation 工具读取并更新当前任务。`,
          channelId: effectiveChannelId,
          modelId: effectiveModelId,
          workspaceId: effectiveWorkspaceId,
          permissionModeOverride: automation.permissionMode ?? 'bypassPermissions',
          triggeredBy: 'automation',
          startedAt: runAt,
        },
        {
          source: 'bridge',
          onError: (error) => finish('error', error),
          onComplete: () => finish('success'),
          onTitleUpdated: () => { /* 子会话标题不需要特殊处理 */ },
        },
      ).catch((err) => {
        finish('error', err instanceof Error ? err.message : '未知错误')
      })
    })
  } catch (err) {
    console.error(`[定时任务] ${automation.name} 执行异常:`, err)
    const run: AutomationRun = {
      runAt,
      sessionId: '',
      status: 'error',
      durationMs: Date.now() - runAt,
      error: err instanceof Error ? err.message : '未知错误',
      catchUp: catchUp || undefined,
    }
    appendRun(automation.id, run)
    broadcastChanged()
    void notifyAutomationRunFinished({ automation, run }).catch((notifyError) => {
      console.error(`[定时任务] 发送异常通知失败: ${automation.name}`, notifyError)
    })
  } finally {
    runningAutomations.delete(automation.id)
  }
}

/** 立即运行一次（手动触发，不影响调度计时之外的逻辑） */
export async function runAutomationNow(id: string): Promise<void> {
  const automation = getAutomation(id)
  if (!automation) throw new Error(`定时任务不存在: ${id}`)
  // 草稿态（缺 channelId / workspaceId）拒绝运行，兜底前端 disabled 防止 IPC 绕过
  if (!automation.channelId || !automation.workspaceId) {
    throw new Error('请先为该任务配置模型与项目')
  }
  await runAutomation(automation, true)
}

/** 一个 tick：扫描所有 active 且到期的任务并触发 */
function tick(): void {
  const now = Date.now()
  for (const automation of listAutomations()) {
    if (!automation.active) continue
    // 完整度兜底：老用户可能存在「active=true 但缺工作区 / 渠道」的历史数据，跳过避免运行时崩溃
    if (!automation.channelId || !automation.workspaceId) continue
    if (now < automation.nextRunAt) continue
    if (runningAutomations.has(automation.id)) continue
    // 已在补跑队列里等待的任务由队列串行执行，tick 不能插队并行触发
    if (pendingCatchUpIds.has(automation.id)) continue
    // 来源会话忙时跳过（极端情况下的额外保险，主要靠新建子会话规避）
    if (automation.sourceSessionId && isAgentSessionActive(automation.sourceSessionId)) {
      continue
    }
    // 不 await，让多个任务可以并行触发；各自有 runningAutomations 重入保护
    void runAutomation(automation)
  }
}

/**
 * 启动调度器
 *
 * 恢复策略：
 * - 误过期的任务先补跑一轮，按队列串行执行（同一时刻只跑一个，避免启动即拉起多路 Agent）
 * - 除 once 外，先把 nextRunAt 推进到未来，避免 tick 与补跑重复触发
 * - interval 只在「每日执行窗口 + 运行日」内补跑，窗口外只顺延
 */
export function startScheduler(): void {
  if (tickTimer) return
  const now = Date.now()
  const plan = planStartupCatchUps(listAutomations(), now, computeNextRunAt)

  for (const item of plan.reschedules) {
    setNextRunAt(item.automation.id, item.nextRunAt)
  }

  tickTimer = setInterval(tick, TICK_INTERVAL_MS)
  if (plan.catchUps.length > 0) {
    for (const item of plan.catchUps) pendingCatchUpIds.add(item.automation.id)
    console.log(`[定时任务] 检测到 ${plan.catchUps.length} 个错过任务，将串行补跑`)
    void runCatchUpQueue(plan.catchUps)
  }
  console.log(`[定时任务] 调度器已启动，tick 周期 ${TICK_INTERVAL_MS / 1000}s`)
}

/** 等待补跑间隔；返回 false 表示调度器已停止，队列应终止 */
function waitForCatchUp(ms: number, token: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    catchUpWaitResolve = resolve
    catchUpWaitTimer = setTimeout(() => {
      catchUpWaitTimer = undefined
      catchUpWaitResolve = undefined
      resolve(token === catchUpQueueToken)
    }, ms)
  })
}

/**
 * 串行补跑队列：上一个任务真正结束后再等待固定间隔，然后执行下一个。
 * 每个任务执行前重新读取最新状态，已删除 / 已暂停 / 配置不完整的任务直接跳过。
 */
async function runCatchUpQueue(
  items: Array<{ automation: Automation; missedAt: number }>,
): Promise<void> {
  const token = catchUpQueueToken
  for (let index = 0; index < items.length; index++) {
    if (token !== catchUpQueueToken) return
    const item = items[index]!
    const waitMs = index === 0 ? CATCH_UP_FIRST_DELAY_MS : CATCH_UP_BETWEEN_RUNS_MS
    const alive = await waitForCatchUp(waitMs, token)
    if (!alive) return

    const latest = getAutomation(item.automation.id)
    if (!latest || !latest.active || !latest.channelId || !latest.workspaceId) {
      pendingCatchUpIds.delete(item.automation.id)
      console.log(`[定时任务] ${item.automation.name} 启动补跑前状态已变化，跳过`)
      continue
    }

    pendingCatchUpIds.delete(item.automation.id)
    console.log(
      `[定时任务] ${latest.name} 启动补跑（原定 ${new Date(item.missedAt).toLocaleString('zh-CN')}）`,
    )
    try {
      await runAutomation(latest, false, { catchUp: true })
    } catch (error) {
      // 单个任务异常不能中断后续补跑
      console.error(`[定时任务] ${latest.name} 启动补跑异常:`, error)
    }
  }
  pendingCatchUpIds.clear()
}

/** 停止调度器（before-quit 调用） */
export function stopScheduler(): void {
  catchUpQueueToken += 1
  pendingCatchUpIds.clear()
  if (catchUpWaitTimer) clearTimeout(catchUpWaitTimer)
  catchUpWaitTimer = undefined
  catchUpWaitResolve?.(false)
  catchUpWaitResolve = undefined
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = undefined
    console.log('[定时任务] 调度器已停止')
  }
}
