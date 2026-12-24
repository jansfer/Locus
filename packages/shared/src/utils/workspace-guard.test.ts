import { describe, expect, test } from 'bun:test'
import {
  assertSessionWorkspaceMoveAllowed,
  resolveNonBotFallbackWorkspaceId,
  resolveSyncableGlobalWorkspaceId,
} from './workspace-guard'

const workspaces = [
  { id: 'ws-bot', slug: 'bot-abc', botId: 'p1' },
  { id: 'ws-default', slug: 'default' },
  { id: 'ws-work', slug: 'work' },
  { id: 'ws-arch', slug: 'arch', archived: true },
]

describe('会话迁移到工作区的 Bot 边界校验', () => {
  test('Given 普通会话与 Bot 会话 When 校验迁移目标 Then 仅允许普通→普通与 Bot→自身 Bot 工作区', () => {
    expect(() => assertSessionWorkspaceMoveAllowed(undefined, undefined)).not.toThrow()
    expect(() => assertSessionWorkspaceMoveAllowed(undefined, undefined)).not.toThrow()
    expect(() => assertSessionWorkspaceMoveAllowed('p1', 'p1')).not.toThrow()

    expect(() => assertSessionWorkspaceMoveAllowed(undefined, 'p1')).toThrow('session_move_bot_workspace_forbidden')
    expect(() => assertSessionWorkspaceMoveAllowed('p1', 'p2')).toThrow('session_move_bot_mismatch')
    expect(() => assertSessionWorkspaceMoveAllowed('p1', undefined)).toThrow('session_move_bot_mismatch')
  })
})

describe('全局当前项目防 Bot 污染守卫', () => {
  test('Given 普通 Agent 会话 When 计算可同步的全局工作区 Then 返回其 workspaceId', () => {
    expect(resolveSyncableGlobalWorkspaceId({ workspaceId: 'ws-work' }, workspaces)).toBe('ws-work')
    expect(resolveSyncableGlobalWorkspaceId({ workspaceId: 'ws-not-loaded' }, workspaces)).toBe('ws-not-loaded')
  })

  test('Given Bot 会话（session.botId 或目标 workspace.botId） When 计算同步目标 Then 返回 undefined 不改全局项目', () => {
    expect(resolveSyncableGlobalWorkspaceId({ workspaceId: 'ws-bot', botId: 'p1' }, workspaces)).toBeUndefined()
    expect(resolveSyncableGlobalWorkspaceId({ workspaceId: 'ws-bot' }, workspaces)).toBeUndefined()
    expect(resolveSyncableGlobalWorkspaceId({ botId: 'p1' }, workspaces)).toBeUndefined()
    expect(resolveSyncableGlobalWorkspaceId(undefined, workspaces)).toBeUndefined()
  })

  test('Given 需要回退全局项目 When 解析非 Bot fallback Then 优先 preferred 非 Bot、其次 default、再普通活跃项目，绝不为 Bot 或归档', () => {
    expect(resolveNonBotFallbackWorkspaceId(workspaces, 'ws-work')).toBe('ws-work')
    expect(resolveNonBotFallbackWorkspaceId(workspaces, 'ws-bot')).toBe('ws-default')
    expect(resolveNonBotFallbackWorkspaceId(workspaces, null)).toBe('ws-default')
    const noDefault = workspaces.filter((w) => w.slug !== 'default')
    expect(resolveNonBotFallbackWorkspaceId(noDefault, null)).toBe('ws-work')
    expect(resolveNonBotFallbackWorkspaceId([workspaces[0]!], null)).toBeNull()
    expect(resolveNonBotFallbackWorkspaceId([], null)).toBeNull()
    // 排除刚被归档的当前项目
    expect(resolveNonBotFallbackWorkspaceId(workspaces.filter((w) => w.id !== 'ws-default'), null)).toBe('ws-work')
  })
})
