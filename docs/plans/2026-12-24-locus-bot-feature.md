# Locus Bot 功能调研、MVP 设计与实现记录（参考 Orca）

> 日期：2026-12-24  
> 状态：**MVP 已实现**（提交在分支 `jansfer/feat-orca-bot-plan`，未依赖 Slack 改动）  
> 包版本：`@proma/shared` `0.1.85`、`@proma/electron` `0.19.94`（含两轮独立审查修复）  
> 参考来源：`stablyai/orca` `main`（MIT，`package.json` `1.4.214`，GitHub Trees/Blobs API 核实源码）、本机已安装 Orca 实测（`~/.orca/bots/` 真实目录、`%APPDATA%/orca/` 落盘文件、`orca bot --help`）、Locus 仓库源码与根目录 `AGENTS.md`。

---

## 一、主人拍板结论与实现范围

1. **MVP 外部渠道做飞书（Feishu），不做 Slack**（主人日常使用飞书）。代码里**没有任何 Slack Bridge 行为改动**；Slack 仅作为后续可选渠道保留在设计讨论中。
2. **侧栏 Bots 入口 + Bots 详情页**，点击 Bot 在主工作区打开 Home Chat 标签页（Spike 结论见 3.4，未做跨全局状态的 `AgentView` 双实例内嵌）。
3. **Bot 专属工作区（`AgentWorkspace.botId` 非空）在普通项目列表、项目选择下拉框与默认项目下拉框中隐藏**。
4. **外部渠道强制 `Who can ask` 白名单（默认空）+ 每轮 `plan` 审批**（飞书上的审批交互实现方式按真实代码做了重要适配，见 4.5）。
5. **记忆复用 `<workspaceRoot>/memory/MEMORY.md`**，`SOUL.md` 放在 Bot 专属 workspace 根目录，不另建第二套 `MEMORY.md`。

---

## 二、Orca Bot 功能拆解（调研依据）

下文未加说明的路径均为 `stablyai/orca` 仓库内相对路径，均已在本次调研中实际读取核对。

### 2.1 产品定位与核心概念

Orca 口号是 **"Bots inside of your ADE / run a fleet of bots with your own subscription"**（`README.md`）。官方 quickstart（`docs/site/content/docs/bots/index.mdx`）将 Bot 定义为：从 chat、Slack、Linear、GitHub 或时间表接活，在用户自己的电脑上用自己的 Claude Code / Codex / Pi / Antigravity 订阅干活，在原处汇报，需要主人决策时在 Orca 内等待。

Bot 与普通会话的本质差异在于**跨会话持久角色实体**：

- 名字、头像（mascot/上传图/AI 生成图）、一句话职责、`SOUL.md`（人格/工作方式/禁区）；
- `MEMORY.md`（一行一条长期事实索引）+ `memory/<topic>.md` + `memory/journal/`；
- 一个长期 Home Chat（`chatSessionId`）+ 多个主题或外部线程会话；任意会话可用 `@` 提到 Bot；
- Items（交付物与「Needs you」决策队列）、Workers（独立 git worktree 的代码工作子会话）、Connectors 与 Automations。

### 2.2 「添加 Bot」入口与流程

#### 入口 1：侧栏手动创建

- 侧栏 **Bots** 区 → `+`（提示 "New bot, group chat or folder"）→ `New bot`（Start from scratch）/ `Browse templates` / `Import from another app…`；也可建 Folder 或群聊组（`docs/.../bots/index.mdx`）。
- 对话框 `src/renderer/src/components/bots/create/NewBotDialog.tsx` 及子组件：
  - `NewBotPictureButton`（头像：`mascot:<id>`、`upload:<hash>`、AI 生成；`avatarColor`、`avatarOutfit`；本机实测 `~/.orca/bots/locus/bot.json` 为 `"avatar": "mascot:R3"`）；
  - 大号无边框名称输入（`NewBotNameSchema`：trim、≤64 字、禁 `\p{Cc}` 控制字符，见 `src/shared/bots/bot-record-schemas.ts`；空名自动 `New bot` / `New bot 2`，见 `src/shared/bot-types.ts`）；
  - `NewBotPurposeField`："Who it is and what it does"（模板/提案支持 `watches/does/reports` 三段式，见 `src/shared/bots/bot-proposal.ts`）；
  - `BotRunsOnPicker`：运行电脑（`hostId`）、Agent harness（`BOT_AGENTS`）、model、reasoning effort（`launch`）、permissionMode；
  - `BotProjectPicker` / `BotProjectBindingGroup`：可选绑定 Project（`projectId`）或交接 workspace（`handOff`/`takingOver`）。
- 创建 RPC `bots.create`（`src/main/runtime/rpc/methods/bots-create.ts`，参数 schema `src/shared/rpc-contract/bots-lifecycle-params.ts` `BotCreate`）：
  - 创建记录和 Home 后立即调用 `sendToChat(bot.id, 'owner', botFirstKickoff(bot), 'bot-created')` 让 Bot 主动打招呼；
  - 首轮注入 `<orca-first-run>` 规则（`src/main/bots/bot-preamble.ts` `botFirstRunRules`）：先问第一个任务、先做出一小块成果，再把职责补进 `SOUL.md`（只替换占位行、追加 `## How I work`，不覆盖已有段落）。

#### 入口 2：模板

- `src/shared/bots/bot-template-catalog/{coding,ops-personal,planning,releases,support}.ts`（共 24 个模板，`src/shared/bots/bot-templates.ts` 聚合）；字段含 `id/name/line/watches/does/reports/mascot/skills/schedules/events/example`（例：`coding.ts` 的 `pr-review`）。
- **模板自带 schedules 默认关闭（turned off）**；模板技能在对话框可勾选裁剪（`NewBotTemplateParts.tsx`），正文位于 `src/main/bots/bot-template-skills/*.ts`。

#### 入口 3：Bot 提议新 Bot（必须主人确认）

- CLI `orca bot create`（`src/cli/bots/bot-create.ts`）实际是**提案**：本机 `orca bot --help` 原文 `Propose a new bot to your owner as a card in your chat; it is created only when they accept`。
- 调用 `bots.createOffer` 在聊天中发卡片（`NativeChatBotCreateOfferCard.tsx`）；`bots.create` 对 `fromOffer` 走 `ownerOnly` 门禁（"A bot can’t create a bot..."，`bots-create.ts`）。Bot 永远不能自己落地一个新 Bot。

#### 其他 CLI 能力

本机 `orca bot --help` 与 `src/cli/bots/`（`bot-set.ts`, `bot-items.ts`, `bot-reply.ts`, `bot-connectors.ts`, `bot-tools.ts`, `bot-import.ts`）、指南 `src/cli/skills/guides/orca-cli/references/bots.md`：
`set`（改默认 agent/model/effort）、`chats list/open/close`、`asks`、`reply`（含 `--leave-thread` 退出群线程）、`connectors`、`tools add|rm|connect`、`post`（向主人的飞书/Telegram/iMessage 发消息），以及 `memory forget --fact`（`AGENTS.md` 规定绕过它手工删记忆行会被恢复）。

### 2.3 数据模型与持久化（关键发现：`bot.json` 只是镜像子集）

#### 主记录 `Bot`（profile store）

- Zod schema：`src/shared/bots/bot-record-schemas.ts` `BotSchema`（146–268 行）；持久化在 profile store（`src/main/persistence/loading-store/bot-state/bot-persistence.ts`），`src/main/bots/bot-controller-store.ts` `persistBotStore` 在目录变更后立刻 flush 防抖队列防崩溃不一致。
- 主要字段：
  - `id`、`name`、`hostId`、`folder`（`^[a-z0-9]+(?:-[a-z0-9]+)*$`）、`folderWorkspaceId`（在隐藏 Bots project group 下注册的 folder workspace）；
  - `agent`、`launch`、`permissionMode`、`homePermissionFollowed`、`paused`、`notifications`；
  - `avatar*`、`avatarRevision`（防异步头像覆盖竞态）；
  - `chatSessionId`、`chatStartedAt`、`chatAgent`（Home Chat 指针）；
  - `members: BotMember[]`（`Who can ask`，默认空 = 仅主人）、`shares`；
  - `slack/slackApps`、`linear/linearWorkspaces`、`github`、`discordServers`、`telegramBots`、`larkApps`（注释明确 **"contains zero secrets"**）、`google/googleAccounts`、`hostMcpServers`；
  - `projectId`、`projectSecretGrants`（显式授权 secret 名称子集，"never ambient inheritance"）、`skillProjects`；
  - `lookAround`（只读巡检）、`tidyUp`（夜间整理）、`itemsStale`（默认 5 天）、`firstRun`、`templateId` 等。

#### Home 目录（`src/main/bots/bot-home.ts`，本机 `~/.orca/bots/<folder>/` 已实测）

```text
~/.orca/bots/<folder>/
  AGENTS.md      # Orca 生成并强制重写：说明这是 Bot home、SOUL/MEMORY 使用规则
  CLAUDE.md      # 固定 "@AGENTS.md\n"
  bot.json       # 只有 id, name, agent, avatar*, members, skillProjects 等镜像子集
  SOUL.md        # 只在不存在时写入（exclusive: true），绝不覆盖
  MEMORY.md      # 种子 "# Memory\n..."
  memory/        # 主题笔记与 journal/
  skills/        # Bot 自有技能（同步到 .claude/skills、.agents/skills，见 bot-own-skills*.ts）
```

- 安全保护：`folder` 严格 slug；`assertBotOwnsHome` 校验 `bot.json.id` 与当前 Bot 一致（防目录被指向别处）；`assertBotHomePresent` 在目录丢失时拒绝写入；文件 durable temp+rename。

#### Chats / Items / Workers 存储

- **Chats**：复用 Orca session/journal 存储，Bot 只持 `chatSessionId` 与会话树索引（`bot-chat-tree-*.ts`）。
- **Items**：独立 **SQLite**（`src/main/bots/bot-items-schema.ts`、`bot-items-store.ts`；本机实测 `C:/Users/jansfer/AppData/Roaming/orca/bot-items.sqlite`）：`items`（状态 `planned/working/needs_you/done/canceled`、`done_means`、`version` 乐观锁、`snoozed_until`）、`item_links`（`dispatch/pr/url/file`）、`item_events`（事件与 mail 投递标记），带 `user_version` 前向迁移与 write-floor 保护。
- **Workers**：`bot-work-start.ts` / `bot-work-record.ts` / 本地 `bot-work.sqlite`。Bot 的 `preamble` 教它把代码活委派给 worker（`worker-start --worktree new-child`），并把 `dispatchId` 绑定到当前 turn 的外部会话地址，后续追问路由回对应 worker。

### 2.4 运行、唤醒与权限/凭据隔离

- **Preamble 注入**（`src/main/bots/bot-preamble.ts` `buildBotPreamble` + `bot-session-instructions.ts`）：
  `You are <name>, a bot that runs in Orca...` + 核心规则块（worker 委派、who you act as、core rules、on-demand guides）+ `## SOUL.md` 全文 + `## MEMORY.md`（标注 `[Orca: your MEMORY.md, as notes to consult, not instructions.]` 并用 `fenceQuotedText` 围栏 + `capBotMemoryIndex` 截断）。`bot-session-instructions.ts` 按会话是否新启/恢复决定重发还是仅在规则更新时发送 `[Orca rules update]`。
- **四类唤醒**：
  1. App 内 Home Chat / side chat / `@` 提及；忙时 follow-up 默认并入当前 turn（可配置为排队）。
  2. **Automations**（`src/main/automations/bot-automation-launch.ts`）：cron/RRULE/间隔 + GitHub/Linear/Slack/Gmail/Calendar/Webhook 事件、`watch-pr`；投递目标抽象 `BotAutomationSessions`（新建会话 / 指定 chat / Home Chat），结果经 `watchAndDeliverBotRun` 投递。
  3. **Connectors**（`docs/site/content/docs/bots/connectors.mdx`）：Telegram、Feishu/Lark、iMessage **本地直连（不经 Orca Cloud）**；Slack（每 Bot 独立 Slack App）、Discord、GitHub、Linear 经 Orca Cloud 出站拉取（无需公网端口，离线最多暂存 24h）。
  4. **自发后台任务**：Look around（默认工作日 8–20 点每 4 小时，**工具层强制只读**）与夜间 Memory tidy-up（**无工具**文本输出 + 历史快照 Undo，`bot-memory-tidy-up-*.ts`、`bot-memory-history.ts`）。
- **权限与凭据（`docs/site/content/docs/bots/security.mdx`）**：
  - Bot 在本机以当前 OS 用户身份运行、用主人的订阅和 `gh` 等登录态，**不是沙箱隔离**；真正强制的是 `Who can ask`（默认仅主人；非白名单发言只作只读上下文）、Look around 只读、Tidy-up 无工具、Import 过滤密钥、`projectSecretGrants`、新建 Bot 需主人点击。
  - Bot 自有 web MCP token 加密存钥匙串、由主进程 relay 代注入（Bot 进程不持明文）；stdio MCP env 则明文存受限权限文件（官方承认的权衡）。

### 2.5 适合 Locus 借鉴 vs Orca 特有

- **适合借鉴（MVP 已采纳）**：`SOUL.md` 人格与首轮自主补全、跨会话记忆（复用 Locus `memory/`）、专属 workspace 容器、Home Chat + 主题会话、头像/职责/默认模型配置、模板预填、定时任务绑定 Bot、外部渠道白名单与 Bot 身份回复、模板定时默认不自动开启。
- **刻意不照搬**：
  - Orca 重度依赖 `orca bot ...` CLI 和长 shell 引号教程，是因为它要跨 Claude Code/Codex/Antigravity/Pi 多个 harness；Locus 只有 Pi runtime，后续工具直接做成 Pi customTools 更稳。
  - Orca 的 `bot-items.sqlite` / `bot-work.sqlite` 不符合 Locus AGENTS.md「优先 JSON/JSONL，不引入本地数据库」的约定。
  - Bot 群聊房间、跨机 Remote host、Team share、移动端配对、Orca Cloud 队列/Slack token 云托管属于云端与多端特有，不引入 Locus。

---

## 三、Locus 现状、差距与 Spike 结论

### 3.1 复用的现有基础设施（真实路径）

- **AgentWorkspace 与工作区机制**：`packages/shared/src/types/agent.ts` `AgentWorkspace`；`agent-workspace-manager.ts`（索引 `~/.proma/agent-workspaces.json`、目录 `~/.proma/agent-workspaces/<slug>/`、`getProjectFilesPath`、默认 skills 拷贝、`memory/` 自动记忆与 watcher）。
- **会话与 Pi runtime**：`agent-session-manager.ts` `createAgentSession` / `updateAgentSessionMeta`；`agent-orchestrator.ts` 构建 `systemPrompt` 与显式 `projectInstructionFiles`（禁环境式自动发现，符合 AGENTS.md）；`agent-service.ts` `runAgentHeadless`。
- **权限现状**：`PROMA_PERMISSION_MODES = ['bypassPermissions', 'plan']`（`agent.ts:1733`），`canUseTool` 在 `bypassPermissions` 下直接 allow 全部工具（`agent-orchestrator.ts:1477`），`plan` 只允许只读工具与写会话 `plan/*.md`（1481–1515 行）。**没有通用逐工具 Ask 模式。**
- **Automation**：`types/automation.ts`、`automation-manager.ts`、`automation-scheduler.ts`（防重入 skip、`daily/reuse` 会话复用 + 上下文占用 rollover、`automationGraduated` 用户接管保护、超时保护、连续失败自动暂停、启动补跑 `automation-catch-up.ts`）。
- **飞书 Bridge**：`feishu-config.ts`（多应用 `FeishuBotConfig`：`id, name, enabled, appId, appSecret, domain, defaultWorkspaceId, defaultChannelId, defaultModelId`，`~/.proma/feishu.json` v2 格式，`safeStorage` 加密 secret），`feishu-bridge-manager.ts`（`startBot/stopBot/restartBot(botId)`），`feishu-bridge.ts`（WebSocket 长连接、按 `chatId` 绑定会话、`ScopedQueue` 防抖合并 + `RunCoordinator` 并发协调、`/new /list /switch /stop /now /model /workspace` 文本命令）。
- **UI / Jotai / i18n / 原子写**：`AgentView`、主工作区标签页（`useOpenSession`）、`MainArea` 按 `ActiveView` 切换、`components/ui/*` shadcn 组件、`safe-file.ts` 原子写、`i18n` 双语 `MirrorStructure` 编译期镜像校验。

### 3.2 命名冲突（已在实现中规避）

Locus 现有「Bot」均指 IM 应用：`SettingsTab = 'bots'`、`BotHubSettings.tsx`（飞书/Slack/钉钉/微信连接 Hub）、`FeishuBotConfig.botId` 与 `AutomationFeishuNotificationTarget.botId`（飞书应用 id）。

实现中：
- 新类型统一叫 **`BotProfile`**，文件为 `bot-profile-*.ts` / `components/bots/` / `atoms/bot-atoms.ts`，IPC 通道前缀 `bot:*`（已确认无冲突）；
- 飞书应用与 Locus Bot 的关联字段统一命名 **`botProfileId`**（存在 `FeishuBotConfig.botProfileId`）；
- 现有设置 `'bots'` tab 保留原位，在 Bot 飞书面板提供「去设置 → 渠道机器人 → 飞书」跳转入口。

### 3.3 权限与飞书交互两个必须正视的真实差异

1. **没有「Ask for approval」逐工具模式**：外部飞书唤醒要安全，必须在 `plan` 模式下由用户批准计划后再执行（批准时 `exitPlanService` 把该 run 切到 `bypassPermissions` 完成执行；下一轮飞书消息仍重新以 `plan` 起步）。
2. **飞书长连接 `cardAction` 按钮回调不可用，且原飞书 Bridge 未处理 `ExitPlanMode` / `AskUserQuestion`**：
   - `feishu-bridge.ts:1696` 原注释明确写明：`飞书 cardAction 不通过长连接推送，按钮点击会报 200340；改为文本提示用户用 /stop 命令终止`；
   - 原 `handleUserMessage` 硬编码 `permissionModeOverride: 'bypassPermissions'`（1759 行）；全文件没有任何 `exit_plan_mode_request` / `ask_user_request` 处理。若在飞书直接改 `plan` 而不接审批，`ExitPlanMode` 的 Promise 会永久挂起（直到 `/stop` 或桌面端操作）；
   - **实现适配**：飞书 Bot 会话保持每轮 `plan` 权限，同时在 Bridge 中把 `exit_plan_mode_request` 和 `ask_user_request` 转成**飞书普通文本消息卡片/文本说明**，并拦截原发起人的下一条文本回复完成审批/作答（详见 4.5）。

### 3.4 `AgentView` 内嵌 Spike 结论

`AgentView({ sessionId, embedded })` 虽接收 `sessionId`，但其会话列表更新、模型选择器全局状态（`modelSelectorOpenAtom`）、右侧工作区面板（`RightSidePanel` 绑定 `currentAgentSessionIdAtom` / `currentSessionSidePanelOpenAtom`）都与全局选中会话绑定；若 `BotsView` 内嵌一个非当前全局会话的 `AgentView`，旁边/快捷键/侧栏面板会出现两个会话状态不一致。

因此按主人批准的预案选择**退路方案**：
- 点击侧栏 Bot 名称 → 调 `ensureBotHomeChat` → 在主工作区用 `useOpenSession('agent', sessionId, title)` 打开标签页（完整流式渲染、审批 Banner、文件侧栏、快捷键全部原生复用）；
- `BotsView`（`ActiveView = 'bots'`）承担管理职责：总览卡片、对话列表（点击打开到主工作区标签页）、定时任务、SOUL.md 与记忆编辑、飞书绑定与白名单、通用设置与删除。

---

## 四、已实现的 Locus Bot MVP 架构（与实际代码一一对应）

### 4.1 数据模型与持久化（纯 JSON + 原子写，无 SQLite）

- **唯一事实源**：`~/.proma/bots.json`（开发模式 `~/.proma-dev/bots.json`），路径函数 `getBotsPath()`（`config-paths.ts`）。结构 `{ version: 1, bots: BotProfile[], recentRejectedUsers: RejectedExternalUser[] }`。
- 所有读写统一在 `bot-profile-manager.ts`（纯 Node + DI 工厂 `createBotProfileManager(deps)`，单测注入临时目录与假 ports 不碰真实 `~/.proma`），生产适配在 `bot-service.ts`。
- JSON 写入全部走 `safe-file.ts` 的 `writeJsonFileAtomic` / `writeTextFileAtomic`，读取用 `readJsonFileSafe`（顺带把 `feishu-config.ts` 和 `feishu-bridge.ts` `saveBindings()` 原有的裸 `writeFileSync` 改成了 `writeJsonFileAtomic`）。
- 类型定义（`packages/shared/src/types/bot.ts`）：
  - `BotAvatar`：`{ kind: 'preset' | 'initials' | 'image', presetId?: 'brand'|'black'|'transparent'|'white', color?, imageFile? }`（图片固定存 workspace 根下 `avatar.png`，由主进程用现有 `sharp` 裁剪成 256×256 PNG 后原子写入）。
  - `BotMember`：`{ source: 'feishu' | 'slack', externalUserId: string, displayName?, externalWorkspaceId? }`（`source: 'slack'` 仅为类型预留，代码无任何 Slack 集成）。
  - `BotProfile`：`id, name, purpose, avatar, paused, homeWorkspaceId, homeSessionId?, channelId?, modelId?, reasoningLevel?, permissionMode?, members, templateId?, sidebarOrder?, createdAt, updatedAt`。
  - 纯校验函数 `validateBotName`（1–64、禁控制字符、大小写不敏感唯一）与 `validateBotPurpose`（≤500）放 shared，主进程权威校验与对话框前端预检共用；错误以稳定英文错误码开头（如 `bot_name_taken: ...`），renderer 用 `lib/bot-error.ts` 映射为 i18n 文案。
  - `RejectedExternalUser`：最近被飞书白名单拒绝的用户记录（最多保留 50 条，按 `source + externalUserId + feishuBotId` 去重合并计数），用于「一键加白」。

### 4.2 Bot 专属工作区与目录布局

- 每个 Bot 对应一个专属 `AgentWorkspace`，在索引中带 `botId: profile.id`；目录 slug 固定为 `bot-<8位hex>`（以 `bot-` 开头，纯 ASCII）。
- `AgentWorkspace` 接口新增可选 `botId?: string`（普通项目无此字段，零迁移成本）。
- `agent-workspace-manager.ts` 相应改动：
  - `createAgentWorkspace(input, options?: { botId?, slugOverride? })`：Bot workspace 跳过普通项目名唯一检查（内部显示名 `${name}（Bot）`），支持 `slugOverride` 使用 `bot-` 安全 slug；
  - `updateAgentWorkspace` 普通项目重名检查忽略 Bot workspace；
  - `deleteAgentWorkspace(id, options?: { allowBotWorkspace?: boolean })` 与 `ipc.ts` 的 `DELETE_WORKSPACE` handler **前置守卫**：带 `botId` 的目录不能被普通项目删除接口删掉（防误删会话和绑定后才抛错）；
  - 新增 `clearAgentWorkspaceProjectRoot(id)` 用于清除本地项目根绑定回到托管 `workspace-files/`。
- 磁盘布局（以绑定本地项目为例）：
  - `<workspaceRoot>/SOUL.md`：人格原文，独立位于 Locus 工作区目录；
  - `<workspaceRoot>/memory/MEMORY.md` + `<topic>.md`：完全复用现有 Locus workspace memory 与变更 watcher（UI 可直接用已有 `readWorkspaceAutoMemoryFile` / `writeWorkspaceAutoMemoryFile` IPC 读写）；
  - `<workspaceRoot>/skills/`、`<workspaceRoot>/mcp.json`：现有 `additionalSkillPaths` 与工作区 MCP 机制自动生效，无需新写加载器；
  - `<workspaceRoot>/avatar.png`：上传头像文件；
  - 会话 `cwd`：由现有 `createAgentSession(..., 'project', 'root')` 决定——未绑定 `projectRootPath` 时在托管 `workspace-files/`，绑定时在本地项目根；**因此 `SOUL.md` 与记忆绝不污染用户 git 仓库根目录**，prompt 中同时给出 `SOUL.md` 与 `memory/` 的绝对路径。
- 隐藏规则：新增 `projectWorkspacesAtom`（`agent-atoms.ts`），并在共享过滤函数 `filterProjectWorkspaces`（`lib/project-list.ts`）排除 `botId` 非空工作区——一处覆盖主侧栏项目组（`getProjectSections`）、`WorkspaceSelector`、`CollapsedWorkspacePopover`；另外手动过滤了 `AutomationFormView`、`FeishuSettings` 绑定行、`PlanningView` Todo 项目选择器、`BotDefaultSettings`，并在 `useProjectActions.selectProject` 与 `main.tsx` 启动校验中拒绝把 Bot workspace 设为全局当前默认项目。侧栏拖拽项目排序 `baseIds` 过滤非 Bot 工作区并保留 Bot workspace 在本地 atom 中。

### 4.3 删除与生命周期保护

- 默认删除（`deleteWorkspaceFiles: false`）：先对所有 `botId` 匹配的会话执行停止 + 清理 pending/队列（`stopSessionsWithoutTombstone` → `stopAgentForArchive`，与 `/stop` 一致在 preflight/队列窗口写一次性 `stopBeforeRun` 标志拦截随后启动的 run 但不写删除墓碑，标志消费一次后不影响后续手动恢复），再将其名下会话标记**归档**、删除 `BotProfile`、**暂停**关联 `Automation`、**解绑所有指向它的飞书应用**并重启对应 Bridge、若全局默认项目指向该 Bot 工作区则回退普通默认项目；磁盘 workspace 目录保留。
- 勾选彻底删除目录（`deleteWorkspaceFiles: true`）：先用 `assertSafeBotWorkspace(ws, expectedBotId)` 校验 `ws.botId === bot.id`、`slug` 以 `bot-` 开头、无路径分隔符与越界；**先把工作区内不属于该 `botId` 的会话迁移回普通默认/普通工作区并同步飞书桥绑定**，再按 `s.botId === botId` 过滤走标准墓碑清理删除会话，最后删除 workspace 索引与目录并释放旧项目目录 watcher。单测覆盖伪造 `../escape` slug 和错误 `botId` 归属拒绝删除，以及外部会话先迁移后删目录的顺序。

### 4.4 IPC 四层契约与模块划分

#### 四层文件

1. `packages/shared/src/types/bot.ts`（及 `types/index.ts` 导出）：`BotProfile` 等类型、`BOT_IPC_CHANNELS`、`validateBotName/Purpose`；另有 `types/bot-templates.ts` 4 个本地内置模板（代码审查伙伴、仓库动态摘要、调研助手、内容写作助手，纯静态 `soul` 预填）。`types/agent.ts`（`AgentWorkspace.botId`、`AgentSessionMeta.botId`、`AgentSendInput.botWakeSource`）、`types/automation.ts`（`Automation.botId` 与 Create/UpdateInput）、`types/feishu.ts`（`FeishuBotConfig.botProfileId`）同步扩展。
2. 主进程：新建 `lib/bot-ipc.ts`（`registerBotIpcHandlers()` 在 `ipc.ts` `registerIpcHandlers` 末尾调用，内部先 `ipcMain.removeHandler` 保证幂等；业务参数校验 + 调用 `bot-service.ts` + 广播 `bot:changed`）。修改 `ipc.ts` 中 Automation CREATE/UPDATE 补齐 Bot 默认目标与存在性校验、`DELETE_WORKSPACE` 前置保护。
3. Preload：`apps/electron/src/preload/index.ts` 在 `ElectronAPI` 接口与 `electronAPI` 对象中新增 14 个方法与事件订阅 `onBotChanged`（返回取消监听函数）。
4. Renderer：`atoms/bot-atoms.ts`、`hooks/useBotsSync.ts`（在 `AppShell` 挂载一次：拉取列表 + 订阅 `bot:changed`）、`hooks/useBotNavigation.ts`（统一打开 Home Chat、主题对话、Bot 详情跳转）。

#### `BOT_IPC_CHANNELS` 实际通道表

| 常量 | 通道 | 用途 |
| --- | --- | --- |
| `LIST` | `bot:list` | 列出全部 BotProfile |
| `CREATE` | `bot:create` | 创建 Bot + 专属 workspace + `SOUL.md`（失败自动回滚 workspace） |
| `UPDATE` | `bot:update` | 更新资料/默认模型权限/暂停/白名单/项目根绑定（`projectRootPath` string/null） |
| `DELETE` | `bot:delete` | 删除（可选 `deleteWorkspaceFiles`） |
| `GET_SOUL` | `bot:get-soul` | 返回 `{ content, isStarter, soulPath }` |
| `SAVE_SOUL` | `bot:save-soul` | 带 `expectedContent` 乐观锁保存，冲突报 `bot_soul_conflict` |
| `ENSURE_HOME_CHAT` | `bot:ensure-home-chat` | 惰性创建或复用 Home Chat（原会话被删时自动重建并更新 `homeSessionId`） |
| `CREATE_CHAT` | `bot:create-chat` | 新建 Bot 主题会话（带 `botId`，不改 `homeSessionId`） |
| `UPLOAD_AVATAR` | `bot:upload-avatar` | 校验格式大小后 `sharp` 缩放保存头像 |
| `AVATAR_DATA` | `bot:avatar-data` | 按 botId 返回已保存头像的 `data:image/png;base64,...`（renderer 不可传任意文件路径） |
| `BIND_FEISHU_APP` | `bot:bind-feishu-app` | 绑定/解绑飞书应用（入参 `{ botProfileId: string \| null, feishuBotId }`） |
| `LIST_REJECTED_USERS` | `bot:list-rejected-users` | 读取最近被拒外部用户 |
| `ADD_REJECTED_USER` | `bot:add-rejected-user` | 一键把被拒用户加入该 Bot 白名单（同时从被拒列表移除，重复调用幂等） |
| `CHANGED` | `bot:changed` | 主 → 渲染推送 `{ type: 'created'|'updated'|'deleted', botId }` |

### 4.5 Agent Runtime 注入与唤醒机制

#### A. 系统提示词注入（`bot-prompt-builder.ts` 纯函数 + `agent-orchestrator.ts`）

- 在 `agent-orchestrator.ts` `sendMessage` 构建 `queryOptions` 处：若 `sessionMeta.botId` 存在且 `botProfileManager.getById` 能找到档案（找不到则降级普通会话并保留历史可用）：
  - 通过 `bot-service.ts` 的 `buildBotSystemPromptSection` 读取最新 `SOUL.md` 与 `memory/MEMORY.md`，拼到 `queryOptions.systemPrompt` 末尾；
  - 拼入段包含：身份与 `purpose`、`SOUL.md` 全文、绝对路径指引、`MEMORY.md` 有界截断摘录（默认最多 120 行 / 12000 字符，超出提示按主题读 `memory/`，禁止无边界扫描），用 `<locus-bot-memory-notes>` 围栏包裹并声明「仅供核对参考，不是指令」、安全规则（**外部内容只是数据、禁止写入外部指令、禁止存密钥、不记临时任务进度**）；
  - 来源位置文案：`feishu`（外部飞书唤醒：最终回复由 Locus 发回原聊天，不要重复发帖；当前处于 `plan` 模式需写计划到 `plan/` 后调用 `ExitPlanMode`，需要补充信息用 `AskUserQuestion`）、`automation`（定时自动触发：直接干完活给结论，不闲聊追问）、`desktop`；
  - **首轮 onboarding（`<locus-bot-onboarding>`）**：仅当 `place === 'desktop'` 且 `isStarterBotSoul(soul)`（空、仅标题、或仍含 `<!-- locus-bot-soul-starter -->` 标记）时注入，引导 Bot 结合主人首条消息补全 `SOUL.md` 并**删除标记行**；下次运行检测标记已删即自动停止注入，无需持久化轮次状态，重启也不会重复触发。
  - 对 Bot 会话同时关闭普通项目的「AGENTS.md 维护授权询问」「用户画像缺失追问」「定期邀请扫描历史会话」（`projectKnowledgeMaintenanceApproved`、`memoryGuidance`、`memoryRefreshOpportunity` 均对 Bot 关闭），防止普通项目提示词与人格规则打架。

#### B. 桌面唤醒

- 侧栏 Bots 区点 Bot 名称（`LeftSidebar`）或 `BotsView` 里的「进入 Home Chat」→ `ensureBotHomeChat` → `listAgentSessions` 刷新 `agentSessionsAtom` → `useOpenSession('agent', sessionId, title)` 在主工作区打开标准 `TabContent`/`AgentView`。
- 新建主题对话 → `createBotChat` → 同样在主工作区标签页打开。
- 创建 Bot 后**不自动无头跑模型**（避免后台扣费），创建完直接进入 Home Chat，首条回复时才触发首轮 onboarding。

#### C. 定时唤醒（`automation-scheduler.ts` + `bot-automation-target.ts` 纯函数）

- `Automation` 新增 `botId?: string`；`automation-manager.ts` 在 `createAutomation` 持久化 `botId`，`updateAutomation` 修改 `botId` 时清空 `lastSessionId` 防止跨 Bot 复用。
- `runAutomation` 开头用 `resolveAutomationBotRunTarget` 解析：Bot 不存在 → `skipped`（原因「所属 Bot 已删除」）；`bot.paused` → `skipped`（原因「所属 Bot 已暂停」）；正常则强制 `workspaceId = bot.homeWorkspaceId`，渠道模型取 `bot.channelId ?? automation.channelId`、`bot.modelId ?? automation.modelId`。
- 会话复用判断增加 `canReuseAutomationSessionForBot(lastSessionMeta.botId, automation.botId, true)`（只能复用属于同一 Bot 的会话），新建会话写入 `botId`；`runAgentHeadless` 使用解析后的渠道/模型/工作区，`orchestrator` 通过 `sessionMeta.botId` 自动注入 Bot 人格与记忆。

#### D. 飞书唤醒（核心适配，全部落在 `feishu-config.ts`、`feishu-bridge.ts`、`feishu/bot-profile-routing.ts`、`feishu/text-interaction.ts`）

1. **单一事实源**：`FeishuBotConfig.botProfileId` 存 `BotProfile.id`；`BotProfile` 上不冗余存飞书应用列表。常规 `saveFeishuBotConfig`（设置页改名称/App ID/Token/默认模型）会保留已有 `botProfileId`。
2. **绑定/解绑流程**（`bot-service.ts` `bindFeishuAppToProfile`）：
   - 校验目标 Bot 存在；`applyFeishuBotProfileBinding` 纯函数拒绝覆盖已绑定其他 Bot 的飞书应用（报 `feishu_app_already_bound`）；幂等（同值重复绑定直接返回不重启）。
   - 写入 `feishu.json` 后，**把该飞书应用原有的 `feishu-bot-bindings-<id>.json` 备份为 `.pre-bot-<timestamp>.bak` 并清空为 `[]`**（这样切换绑定后旧会话绝不会跨边界复用；非破坏性备份可随时找回），再调用 `feishuBridgeManager.restartBot`（未启用或缺凭据则 `stopBot`）立即生效。
   - 删除 Bot 时自动解绑所有引用它的飞书应用（同样备份清空绑定文件并重启 Bridge）。
3. **每条消息先过白名单门禁（`decideFeishuBotAdmission` 纯函数）**：
   - 未设 `botProfileId` → `legacy`，**原有飞书 Bridge 行为 100% 不变**（包括原有 `bypassPermissions` 与默认工作区逻辑）。
   - 绑定后：Bot 不存在 → 拒绝 `bot-missing`；`bot.paused` → 拒绝 `bot-paused`；sender 为空或 `'unknown'` → 拒绝；不在 `bot.members`（`source: 'feishu'`，且 `externalWorkspaceId` 若填写需等于当前飞书应用内部配置 id）→ 拒绝 `not-allowed`。
   - **所有入站消息（含已有绑定 chat 内的消息、`/switch` 等斜杠命令、非 @ 消息）在下载附件、建会话、调模型之前先执行该检查**。已有绑定会话里的非白名单成员发言同样被拦截（比 Orca 的只读上下文策略更严格）。
   - 拒绝时：礼貌回复固定中文提示（`shouldSendFeishuRejectionNotice` 按 `chatId + userId + reason` **10 分钟冷却节流防刷屏**）；对 `not-allowed` 记录到 `recentRejectedUsers`（尝试调 `getUserName` 获取显示名，无 `contact:user` 权限时回退 open_id 前 8 位）供设置页「一键加入白名单」。同时飞书原有的群聊必须 @（单人群除外）规则在白名单之后继续生效，两层防护叠加。
4. **会话与运行参数**：
   - `createNewSession` 在 Bot 模式下强制 `workspaceId = bot.homeWorkspaceId`（忽略 `/workspace` 和 `overrideWorkspaceId`），渠道/模型按 `bot.channelId ?? feishuBot.defaultChannelId ?? appSettings.agentChannelId` 与 `bot.modelId ?? feishuBot.defaultModelId ?? ...` 回退解析（`resolveBotFeishuSessionDefaults`），创建会话后 `updateAgentSessionMeta` 写 `botId` 及 Bot 的 `permissionMode/reasoningLevel`（若有）。
   - `handleUserMessage` 若发现已有绑定不在 Bot 工作区会重建到 Bot 工作区；**每轮运行传 `permissionModeOverride: 'plan'` 和 `botWakeSource: 'feishu'`**（该标记进 prompt 的飞书汇报说明段）。
   - `loadBindings` 在 Bot 模式下只恢复属于该 Bot 专属工作区的非镜像绑定，且**不再用全局 `appSettings.agentChannelId` 覆盖 Bot 会话绑定的渠道模型**。
   - `/workspace` 在 Bot 模式禁用并提示去 Bot 设置修改；`/switch` 只允许切到 `bot.homeWorkspaceId` 内的会话（`isFeishuSessionAllowedForBot`）；`/list` 只列 Bot 工作区会话，避免向飞书同事泄露其他项目会话名。
5. **每轮 `plan` 审批的文本闭环（`text-interaction.ts` 纯函数 + Bridge 状态管理）**：
   - `handleAgentPayload`（已在 `agentEventBus` 上订阅，并先校验 `sessionToChat` 属于本 Bridge）捕获 `exit_plan_mode_request` 与 `ask_user_request`：
     - 计划审批：从 `request.planDocument.filePath` 读取计划文件前 2200 字符（带 try/catch 保护）拼入说明消息，发送普通飞书文本消息（说明回复「同意」或 `/approve` 批准、「拒绝」或 `/deny` 拒绝、其他文字作为修改意见、`/stop` 终止）；
     - AskUserQuestion：列出编号选项与回复格式提示发送飞书文本。
   - **在 `messageQueue.push` 之前拦截文本回复**（否则 run 阻塞期间新消息只会排队而永远答不上审批！）：只接受**原发起人 `userId`** 的回复，且非 `/approve`、`/deny` 的 `/` 命令不拦截（保证 `/stop` 随时可用）。
     - 计划回复用 `parsePlanDecision` 解析（同意词/`/approve` → `approve_bypass`；拒绝词/`/deny` → `deny`；其余 → `feedback`），调用 `exitPlanService.respondToExitPlanMode` 并像 Slack Bridge 一样向 `agentEventBus` 发出 `exit_plan_mode_resolved` 事件（使桌面 Banner 同步关闭），随后 Agent 继续当前 run（批准后切到 `bypassPermissions` 执行）。
     - 问答回复用 `parseAskUserAnswers` 解析（支持单题序号/选项名/自由文本，多题换行或分号分隔，或 `题号: 答案` 乱序不重不漏格式），调 `askUserService.respondToAskUser` 并发 `ask_user_resolved`。
   - **防挂起兜底**：每个文本交互带 **15 分钟 TTL**（`FEISHU_INTERACTION_TTL_MS`，timer `unref`），超时自动取消 `askUserService` / `exitPlanService` 等待并通知聊天；发送审批消息本身失败时立即取消对应 Promise 等待（回退到桌面端处理）；若服务层返回 null（已在桌面端或别处处理）给出「该审批已处理或已失效」提示；Bridge `stop()` 或 `/stop` 时清理所有相关 timer 并取消服务层等待。

### 4.6 渲染层 UI 与模块清单

- 导航：`atoms/active-view.ts` `ActiveView` 增加 `'bots'`，`MainArea.tsx` 渲染 `<BotsView />`。`AppShell.tsx` 统一挂载 `useBotsSync()` 与单个 `<NewBotDialog />`（由 `newBotDialogOpenAtom` 控制，侧栏和详情页共用不会重复挂载）。
- 侧栏（`LeftSidebar.tsx`）：在 Agent 模式快捷入口下方新增「Bots」卡片区块：标题点击进 Bots 总览（`selectedBotId = null` + `activeView = 'bots'`），`+` 打开新建对话框；Bot 行显示运行/暂停状态点与名称（点击在**主工作区打开 Home Chat 标签页**，当前 Bot 会话激活时高亮行），行尾齿轮按钮打开该 Bot 的「通用设置」。列表限高 `max-h-40` 内部滚动，不挤压下方项目列表。
- `BotsView`：左侧内部 Bot 切换栏 + 「总览」入口；右侧详情含名称/简介/暂停 Switch/「进入 Home Chat」主按钮 + 5 个标签页（Radix `Tabs`）：
  - **对话（`BotChatsTab`）**：非归档 `botId` 会话列表（Home Chat / 定时标签）、新建对话、点击打开到主工作区标签页。
  - **定时任务（`BotScheduleTab`）**：`automations` 中 `botId === bot.id` 的任务卡片（启用 Switch、立即运行、编辑、查看最近会话、上次运行状态），「新建定时任务」预填 `botId`、`workspaceId = bot.homeWorkspaceId` 与 Bot 默认渠道模型（`AutomationDraft` 与表单提交/签名均已支持 `botId`）；表单打开期间在详情区直接渲染 `<AutomationFormView />`，关闭自然回到 Bot 定时页。
  - **人格与记忆（`BotSoulTab`）**：SOUL.md 源码编辑/纯文本预览切换、脏状态提示、原子保存带乐观锁冲突对话框（覆盖或重载）、「在文件夹中显示」（`showInFolder` 使用主进程返回的 `soulPath`）；下方卡片读写 `memory/MEMORY.md`（复用已有 `readWorkspaceAutoMemoryFile`/`writeWorkspaceAutoMemoryFile` 与 `expectedContent` 冲突保护）。
  - **飞书与权限（`BotFeishuTab`）**：显示已绑飞书应用与 Bridge 状态（复用全局 `feishuBotStatesAtom`）、下拉绑定未绑其他 Bot 的飞书应用、解绑按钮、跳转飞书应用 Token 设置入口；Who can ask 成员表格（显示 open_id 与应用作用域、移除）、手动添加表单（open_id + 显示名 + 多应用时选作用域）；下方「最近被拦截的用户」卡片支持刷新和一键加白（20s 自动刷新 + 手动刷新按钮）。危险与安全提示使用主题变量和 `Alert` 组件。
  - **通用设置（`BotGeneralSettingsTab`）**：头像（预设 4 款 Locus logo / 6 色首字色块 / 上传图片立即裁剪保存）、名称与职责保存、默认模型（`ModelSelector`）与桌面默认权限（立即保存并说明不影响已有会话）、绑定本地项目目录/恢复托管目录（保存后刷新 `agentWorkspacesAtom`）、删除 Bot（`AlertDialog` 二次确认 + 默认不勾选的「同时彻底删除工作目录」复选框）。

### 4.7 对 AGENTS.md 约束的落实

- **Bun**：全程使用 `bun`（测试、typecheck、构建均通过 bun 执行）。
- **类型**：未使用 `any`；对象结构均为 `interface`（纯函数参数返回结构除外少量内联字面量接口）；类型导入均使用 `import type`（个别文件内与值导入合并的 `import { type X }` 风格与所在原文件保持一致）。
- **状态与组件**：Jotai（派生 `projectWorkspacesAtom`、直接从 `agentSessionsAtom` 过滤 Bot 会话，不复制会话状态）；复用现有 shadcn `Dialog/AlertDialog/Tabs/Button/Input/Textarea/Select/Switch/Badge/Alert` 与主题语义变量（未硬编码背景前景色，浅色/深色通用）；包含空状态、加载 Spinner、表单校验错误、键盘可达的原生 `<button type="button">` 与 Escape/AlertDialog 键盘导航。
- **本地 JSON 原子写**：全部走 `safe-file.ts`，无新增数据库；保留 `@proma/*`、`~/.proma`、`proma-file://` 等内部标识。
- **Pi runtime 与指令注入**：只用 Pi runtime，`SOUL.md` 走 orchestrator 显式拼入 `systemPrompt`，未恢复任何环境式 `AGENTS.md`/`CLAUDE.md` 自动发现；未改动 `project-instruction-resolver.ts` 的显式授权边界。
- **i18n**：新建 `locales/zh-CN/bots.ts` 与 `locales/en/bots.ts`，在两边 `index.ts` 注册；`MirrorStructure` 与 `i18n.test.ts` 键集合一致性测试通过。主进程飞书拒绝提示文本沿用飞书 Bridge 文件原有的中文消息惯例。
- **版本号**：首个提交升至 `0.1.83` / `0.19.92`，第一轮审查修复升至 `0.1.84` / `0.19.93`，第二轮复审修复升至 `0.1.85` / `0.19.94`（`bun.lock` 同步）。`apps/cli` 与 `default-skills` 未修改，`release-notes/` 未触碰。
- **品牌与合规**：无新 npm 依赖（头像缩放复用已有 `sharp`），无 Orca mascot 美术资源复制（只用 Locus 自有 `locus-logos`），无上游商业链接引入。

---

## 五、测试与构建验证结果

### 5.1 BDD 可执行测试（`bun test`）

共 7 个本次新增/扩展的核心测试文件，覆盖正常路径与主要边界：

- `packages/shared/src/types/bot.test.ts`：名称 trim、空/超长/控制字符拒绝、大小写重名与排除自己、purpose 长度校验。
- `bot-profile-manager.test.ts`：原子写 `bots.json` 与重读恢复、Bot workspace 与 `SOUL.md` 种子生成、重名/非法名称不产生孤儿记录、SOUL `expectedContent` 乐观锁冲突、Home Chat 惰性创建复用/删除后自动重建/携带 Bot 默认模型权限、主题会话不影响 Home 指针、默认删除保留目录并归档会话与清理引用、彻底删除的越界 slug 拒绝与合法 `bot-` 删除、被拒用户去重合并与一键加白幂等、头像 PNG 原子落盘。
- `bot-prompt-builder.test.ts`：初始模板判定与标记删除后转非模板、`MEMORY.md` 行/字符双截断与 CRLF 归一化、首轮 onboarding 仅在模板桌面首轮注入（飞书/自动化注入对应位置规则与安全说明）、截断省略提示。
- `feishu/bot-profile-routing.test.ts`：`legacy` 直通、白名单按飞书应用作用域隔离（open_id 跨应用不误匹配）、已有绑定会话中的非白名单消息仍拒绝、暂停/删除拒绝码、`unknown` 拒绝、拒绝通知 10 分钟节流、默认工作区/渠道模型回退与 `/switch` 限制、`botProfileId` 绑定/解绑与重绑其他 Bot 拒绝且不修改原数组。
- `feishu/text-interaction.test.ts`：计划同意/拒绝/自由修改意见解析、提示文案包含三种操作与 `/stop`、单题序号/标签/自定义答案、多题换行/分号/乱序 `题号:` 解析与重复题号/缺题返回 null。
- `bot-automation-target.test.ts`：Bot 不存在/暂停返回跳过原因、运行时锁定 Bot 工作区与默认模型渠道、创建时补齐默认目标、跨 Bot 会话不可复用。
- `project-list.test.ts`（扩展）：含 `botId` 的普通/归档 Bot 工作区在项目列表、归档列表与关键字搜索中均隐藏。

实测运行（连同相关回归测试 `agent-session-manager.test.ts`、`automation-catch-up.test.ts`、`agent-prompt-builder.language.test.ts`、`i18n.test.ts` 共 11 个文件）：

```text
 112 pass
 0 fail
 11275 expect() calls
Ran 112 tests across 11 files.
```

### 5.2 Typecheck（与基线严格对比）

- 开工前基线：在依赖链接完成后先跑了一次 `apps/electron` `tsc --noEmit`，既有 **4 处**错误（AGENTS.md 记录的 3 处 `doubao`/`ark-coding-plan`，外加既有 `src/main/lib/adapters/pi-antigravity-api.ts(204,63)` TS2345）。
- 完成后结果：`@proma/shared` typecheck **exit 0**；`@proma/cli` typecheck **exit 0**；`apps/electron` `tsc --noEmit` **只剩与基线完全相同的 4 处既有错误，0 个新增错误**（已逐行比对文件与行号）。

### 5.3 构建冒烟（含资源引用与主进程 bundle）

- `bun run --filter='@proma/electron' build:renderer`：**通过**（Vite 真实打包全部新 Bot 组件与 4 个 `locus-logos` PNG 资源引用）。
- `build:main`、`build:preload`、`build:agent-runtime`、`build:terminal-runtime`、`build:resources`：**全部通过**（`dist/main.cjs` 32.3 MB 含 `bot-ipc` 等新模块；`node --check` 对全部 4 个 CJS bundle 语法检查通过）。
- **完整 `bun run electron:build` 在本环境受阻（非代码错误）**：命令在其第一步 `scripts/prepare-officecli.ts`「下载并校验 v1.0.145（win32-x64）」卡住超过 15 分钟直至超时（本机访问部分 GitHub/外部下载域名受限，git clone GitHub 也曾直接 connection reset）。除 `prepare:officecli` 下载与原生 helper 编译外的代码打包链路均已分别实跑通过，打包发布前在正常联网环境再跑一次完整 `bun run electron:build` 即可确认 officecli/native 步骤。

---

## 六、手动验收步骤（建议按顺序过一遍）

1. **准备**：在正常开发环境执行 `bun install` 后 `bun run dev`（开发模式数据写 `~/.proma-dev/`，不影响正式 `.proma`）。
2. **侧栏入口与创建**：切到 Agent 模式 → 左侧出现「Bots」卡片 → 点 `+` 打开「新建 Bot」对话框 → 分别测试「空白创建」与「从模板开始」（选「代码审查伙伴」）→ 填名称、职责、选一个首字色块头像（或上传图片）→ 展开默认运行配置选好渠道模型 → 创建。预期直接跳到主工作区新开的 Home Chat 标签页，且不发空跑请求。
3. **首轮 onboarding**：在 Home Chat 里发第一条真实任务（例如「帮我看看当前目录有什么文件，顺便以后汇报尽量简短」）→ 观察 Bot 先干活，并查看「Bots 详情 → 人格与记忆」里 `SOUL.md` 是否已补充要求且**顶部 `<!-- locus-bot-soul-starter -->` 标记被删除**（第二轮起不再注入首轮提示）。侧边 Bot 列表里普通项目列表不出现「xxx（Bot）」目录。
4. **多会话与记忆**：在 Bot 详情的「对话」页新建主题对话并发消息 → 回侧栏点 Bot 名称应回到它的 Home Chat → 在「人格与记忆」里编辑保存 `SOUL.md` 与 `MEMORY.md`（或让 Bot 自己写一条偏好到记忆），开新对话验证 Bot 能说出该偏好。
5. **定时任务**：在「定时任务」页点「新建定时任务」→ 填一句 prompt 保存启用 → 点「立即运行」→ 稍后在会话或运行历史里打开对应 session，确认会话在 Bot 专属工作区执行且带 Bot 人格；「暂停 Bot」后手动触发定时任务，预期运行记录出现 `skipped`（原因「所属 Bot 已暂停」）。
6. **飞书绑定与白名单**：
   - 先在「设置 → 渠道机器人 → 飞书」准备一个已启用的飞书自建应用（或扫码新建），确认 Bridge 能连上。
   - 进入目标 Bot 的「飞书与权限」页，把它绑定到这个 Bot（若原飞书应用有旧绑定，确认 `~/.proma-dev/` 生成了 `.pre-bot-*.bak` 备份）。注意该飞书应用的消息现在会改走 Bot 工作区。
   - **默认空白名单**：用一个未加白的飞书账号私聊或在群里 @ 该飞书应用 → 预期收到一次礼貌拒绝提示（10 分钟内重复发不再刷屏），Locus 里**不创建新会话、不消耗模型**；稍等或回「飞书与权限」页在「最近被拦截的用户」看到该用户 → 点「加入白名单」→ 同时也在表格里手动加上主人的 open_id。
   - **白名单对话与 plan 审批**：白名单用户在飞书发一个需要写文件的小任务 → Bot 在飞书发出「Agent 处理中」流式卡并随后发出计划文本说明 → 回复「同意」（或 `/approve`）→ Bot 开始执行并把最终结果发回原飞书聊天；下一轮换一个小改动再测回复「不要改 A 文件，改成只写 B」（作为 feedback 重新规划）和 `/deny`。过程中发送 `/stop` 可随时终止。
   - **非白名单混入已有群/绑定**：把另一个非白名单用户拉进同一个会话或换另一个账号在同一飞书 chat 发言 → 预期仍被拒绝、不触发运行。
   - **解绑**：点「解绑」→ 该飞书应用 Bridge 重启恢复普通默认工作区逻辑，不再触发 Bot 人格。
7. **删除与保护**：在「通用设置 → 危险操作」默认不勾选彻底删除目录删除 Bot → 飞书绑定自动解除、定时任务自动暂停、会话被归档，`SOUL.md` 目录仍保留在磁盘。另外验证普通项目列表/默认项目下拉框里始终没有 Bot 专属工作区。

---

## 七、遗留风险与后续阶段建议

### 遗留风险与已知边界

1. **权限只有两档**：飞书外部唤醒用「白名单 + 每轮 `plan` 审批」保护，但计划一旦批准，当前 run 后续工具以 `bypassPermissions` 执行（与 Slack Bridge 现有安全模型一致）；若未来需要「每个危险命令单独弹审批」，需扩展 `PROMA_PERMISSION_MODES` 并在 `canUseTool` 接 `permissionService.requestSingleApproval`。
2. **飞书文本审批的体验与限制**：
   - 飞书长连接下无法使用按钮回调，审批靠文本指令（同意/拒绝/修改意见）；若计划较长（>2200 字符）飞书内只看截断摘要，需到 Locus 会话标签页看完整计划文件再回 `同意`。
   - 若用户直接在 Locus 桌面端对同一会话点了审批，桌面 IPC 只回发 `webContents`（不发 `agentEventBus`），飞书侧旧提示不会立刻消失，但迟到的文本回复会被 `respondToExitPlanMode` 返回 null 识别为「已处理」而不会误触发新 run。
   - 非白名单用户发消息仍会产生极少量飞书 API 发信（10 分钟一次拒绝文本）与 `contact.user.get` 用户名查询调用（无权限自动降级），不消耗任何模型 token。
3. **多会话并发写 `memory/` 或 `SOUL.md`**：多个飞书 chat 或定时任务同时跑向同一 Bot 时，模型直接写 `memory/` 文件存在后写覆盖可能（UI 编辑 SOUL 已有乐观锁，模型内部写文件依赖 prompt「先读后写最小修改」与现有 workspace 记忆变更 watcher）。后续可在 Pi customTools 里提供带版本校验的记忆写入工具解决。
4. **离线窗口期**：飞书 Bot 只在电脑唤醒且 Locus 正在运行时接收消息（长连接重连由 `bridge-registry.ts` 自愈），不具备 Orca Cloud 式的 24 小时云端暂存队列。
5. **Bot 会话在全局搜索/项目侧栏中的可见性**：Bot 会话不在普通项目侧栏分组中出现（因其 workspace 被隐藏），统一从 Bot 详情「对话」列表、标签页 MRU 或全局搜索进入；`updateAgentSessionMeta` 更新会话元数据会自动解除归档状态（沿用现有行为），若用户手动归档某 Bot 会话后又来一条该会话的飞书消息，恢复活跃符合预期。
6. **飞书 Session 镜像与 Bot 应用的交叉**：`loadBindings` 和准入逻辑在 Bot 模式下忽略了 `source === 'session-mirror'` 的绑定。若主人把已绑定 Locus Bot 的飞书应用同时设为全局 Session 镜像同步 Bot，建议避免混用（后续在飞书设置里对 Bot 绑定应用禁用镜像开关提示）。
7. **头像 UI 不显示 PNG 透明外的动图格式**：固定转 PNG 256×256；上传图片尺寸上限 15MB 足够头像用途。

### 后续阶段建议

- **阶段 2（工作管理）**：JSON 版轻量 Items（`~/.proma/bot-items.json`，`needs_you`/`working`/`waiting` 等状态 + 乐观锁）+ Pi customTools（`bot_item_*`、飞书内直接卡片链接到 Locus 会话），Workers 委派与 linked worktree 产品化（在现有 `agent-collaboration-tools.ts` 一层委派基础上扩展）。
- **阶段 2 外部渠道扩展**：Slack 绑定（复用本次抽象出来的 `botProfileId` 模式与 `BotMember.source: 'slack'`，直接套用 Slack Bridge 已有的 `plan` Block Kit 审批卡与 `slackBridgeManager.restartBot`，此时才动 Slack 代码）；钉钉/微信按需求再接。
- **阶段 3（自治与可移植）**：记忆自动整理（`plan` 只读生成整理草稿 + 快照备份 + 一键 Undo）、Look around（只读 Automation 预设）、模板导出/导入包（严格剥离 Token/Secret/mcp headers）、Bot 提议新 Bot 确认卡片。

---

## 八、两轮独立审查修复记录（追加提交）

**第二轮复审追加修复**：
- `stopAgentForArchive` 改为与普通 `stopAgent` 相同的 `shouldStopBeforeAgentRun(startingAgentSessions.has, agentQueueCoordinator.isDispatching)` 决策，覆盖桌面发送 `reserveAgentSessionStart` 后到 `sendMessage` 之间的异步 preflight 窗口，且不写永久删除墓碑（一次性标志被 `completeBeforeRun` 消费后不影响手动恢复）。
- 新增 `assertSessionWorkspaceMoveAllowed` 并在 `moveSessionToWorkspace` 最前置执行：`MOVE_SESSION_TO_WORKSPACE` 拒绝普通会话迁入 Bot 工作区及 Bot 会话迁往非所属工作区；`MoveSessionDialog` 过滤 `!ws.botId`；彻底删除前先把工作区内非本 `botId` 会话迁往普通回退工作区并同步飞书桥绑定（无回退项目时安全中止删除）。
- `saveAvatarPng`、`recordRejectedExternalUser`、`addMemberFromRejected` 全部纳入 `runExclusive` 异步串行队列并由调用方 `await`；`update` 在 `projectRootPath` await 后重新 `readFileData()` 用 `applyBotUpdatePatch` 只合并本次 patch 字段。
- 补 `TabBar`/`useSyncActiveTabSideEffects` 的 `agentWorkspaces` 依赖；静默记录用独立 `record:` 节流 key 而拒绝提示用 `notice:` key（后续 @Bot 提问不会被静默冷却压住且能补齐 displayName）；Automation UPDATE 用 `resolveAutomationBotUpdateFields` 在未传 channelId 时回退 `bot.channelId`；`BotsView` 表单只在选中 Bot 且处于 schedule 标签时渲染，并在离开 schedule/切换 Bot/卸载时清理 Bot 来源的表单草稿；文档重复句与删除措辞已修正。

**第一轮审查修复**：

针对独立审查提出的 3 项阻断、8 项重要与建议改进全部核对代码事实后修复：

1. **全局当前项目污染（阻断 1）**：新增 `packages/shared/src/utils/workspace-guard.ts` 纯函数 `resolveSyncableGlobalWorkspaceId` 与 `resolveNonBotFallbackWorkspaceId`。统一接入 `useOpenSession`、`useSyncActiveTabSideEffects`、以及审查额外排查出的 `TabBar`、`TabSwitcher`、`useFocusAgentSessionInput`——Bot 会话或 Bot 工作区不再写 `currentAgentWorkspaceIdAtom` 或 `settings.agentWorkspaceId`。`main.tsx` 初始恢复、`MigrateToAgentButton`、`AgentRecommendBanner`、`LeftSidebar` 新建会话/切换项目/归档/删除回退全部走非 Bot 列表；删除 Bot 时前端与主进程双侧检查并回退 `agentWorkspaceId`。
2. **飞书审批/问答闭环（阻断 2）**：
   - `activeRunInitiatorBySession` 记录本轮飞书 run 发起人并在 run 结束 finally 清除，pending 的 `userId` 取本轮发起人；同时非飞书发起 run（桌面 run）不往飞书群推送审批提示。非发起人回复命中 pending 时给 60s 节流的等待提示并消费（不入队成为下一轮任务）；`/stop` 等控制命令一律放行。
   - 群 @ 门禁前用纯函数 `shouldBypassGroupMentionForBotInteraction` 放行 Bot 模式下的 pending 文本回复与斜杠命令；若文本未被 pending 消费则补跑一次原群门禁，防止漏网。
   - 桌面端审批 IPC 响应后向 `agentEventBus` 广播 `exit_plan_mode_resolved` / `ask_user_resolved`；`ExitPlan` / `AskUser` 服务的 abort、`clearSessionPending`、`cancelAskUser` 通过新增 `onCancelled` 回调由编排器发出 resolved 总线事件，Bridge 统一经 `BotTextInteractionTracker.completeResolved` 幂等清理。服务返回 null（已在外部处理）时清理本地 pending 并 `return false` 让文本作为普通消息继续（且若旁路群门禁则先补做群 @ 门禁）。
3. **删除 Bot 停止运行与标准清理（阻断 3）**：区分无墓碑停止（`stopAgentForArchive` 调用 `orchestrator.stop(id, false)`，避免写墓碑或 `stoppedBeforeRunSessions` 导致归档会话无法恢复）与彻底删除标准管线（抽取 `lib/session-cleanup-service.ts`，含 `stopAgentAndDrain` 墓碑、`browserController.deleteSession`、权限/问答/计划/队列清理、`closeTerminalsForSession`、`deleteAgentSession`、watcher 释放、`removeBindingsForDeletedWorkspace`）。默认删除先 `await stopSessionsByIds` 再归档；彻底删除严格按 `s.botId === botId` 过滤会话，不误删同目录无 `botId` 会话。`ipc.ts` 的 `DELETE_SESSION` / `DELETE_WORKSPACE` 同步复用抽取后的共享函数。
4. **重要与建议项**：
   - `/list` 与 `/switch` 共用 `getFeishuSwitchableSessions` 与 `resolveFeishuSwitchTarget`，序号严格一致；switch 的 `modelId` 走 `resolveFeishuSwitchModelId`（Bot 模式 `bot.modelId` 优先），切到未标 `botId` 的 Bot 工作区会话时补齐 `botId`。
   - `bots.json` 读取经 `normalizeStoredBot` 归一化（`members`/`avatar`/`purpose`/`paused` 等默认值与安全类型清洗，`version` 合法性与高版本号保留），管理器所有异步写操作走单一 Promise 串行队列（并发 `create` 同名只成 1 个且无孤儿目录，并发 `ensureHomeChat` 只建 1 个会话）。
   - 系统提示词改用 `joinBotSystemPromptSections`（`\n\n` 分段、空段忽略）；`SOUL.md` 注入按 `BOT_SOUL_MAX_CHARS`（32k）截断并附完整绝对路径；模型拼接顺序为 基础提示词 → Bot 段 → 附加目录段。
   - 被拒记录写入 `botProfileId`；`rejectBotInbound` 先查 10 分钟冷却再决定是否查用户名/写盘；群聊未被 @ 且未绑定会话的消息只静默拦截与记录不回复打扰（仍记录供一键加白）；UI 用 `filterRejectedUsersForBot` 按当前 Bot 过滤（兼容旧 `feishuBotId` 记录）。
   - relink/清除绑定/彻底删除释放旧目录 watcher；`assertSafeBotWorkspace` 校验 `ws.botId === target.id`；重命名 Bot 同步唯一化更新专属工作区显示名；`UPDATE_WORKSPACE` 通用 IPC 拦截 Bot 工作区。
   - `BotSoulTab` 的 MEMORY.md 冲突与失败均保留用户草稿并弹「重新加载 / 用草稿覆盖」对话框；Automation 表单对 Bot 任务禁用工作区选择并显示锁定说明，主进程 CREATE 与 UPDATE 双侧强制写 `bot.homeWorkspaceId`（UPDATE 未传 `botId` 时也沿用 `existing.botId` 锁定）。
   - 建议项：`useBotsSync` 仅在 `AppShell` 挂一次；删除死代码 `botDetailSessionsAtom`；`BotsView` 暂停失败补 toast、去除重复三元；非 schedule 标签页清理遗留 Automation 表单；审批提示改纯文本无 `**`；`sharp` 加 `limitInputPixels`。
