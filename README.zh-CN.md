# Locus

<p align="center">
  <a href="./README.md">English</a> | <b>简体中文</b>
</p>

本地优先的桌面 AI Agent，把多模型 Chat、通用 Agent、工作区、Skills、MCP、记忆与自动化放进同一个客户端。数据与配置默认留在你自己的机器上。

> **本仓库是基于 [Proma](https://github.com/proma-ai/Proma) 的修改版**，按 AGPL-3.0 第 5(a) 条要求在此声明：修改日期 2026-10-29，修改方 Jansfer。完整对应源码即本仓库，历史与上游保持同源可追溯。上游版权归 Erlich Liu 所有，详见 [LICENSE](./LICENSE) 与本仓库 `git log` 中的原始提交。

## 目录

- [这是什么](#这是什么)
- [核心能力](#核心能力)
- [面向专业用户的设计](#面向专业用户的设计)
- [下载与安装](#下载与安装)
- [从源码运行](#从源码运行)
- [与上游 Proma 的差异](#与上游-proma-的差异)
- [教程](#教程)
- [贡献](#贡献)
- [来源与致谢](#来源与致谢)
- [许可证](#许可证)

## 这是什么

Locus 是一个面向专业用户的通用桌面 Agent。它不是一个"聊天窗口加几个按钮"的产品，而是把 Agent 真正需要的东西——文件系统、终端、浏览器、Skills、记忆、日程与任务——放进同一个可观察、可干预的界面里。

三个基础判断决定了它的形态：

- **上下文质量决定输出质量**。所以产品的大部分设计都在帮你组织上下文：项目与项目的文件、会话与会话的文件、分层记忆、按项目隔离的 Skills。
- **本地优先**。配置、会话、记忆默认以可移植的 JSON / JSONL 存放在本机，不依赖远端账户即可完整使用。
- **Agent 的运行过程应当可见**。工具调用、文件改动、子会话、终端与浏览器都在界面上呈现，而不是藏在一个加载动画后面。

## 核心能力

- **Chat 模式**：轻量的多模型对话形态，适合快速提问与对照
- **Agent 模式**：带工具、文件系统、终端与浏览器的完整执行形态
- **计划模式**：先产出可审阅的计划，批准后再执行
- **项目分区**：项目根目录与项目文件、会话与会话文件分层管理
- **记忆能力**：项目级 `AGENTS.md` 与分层记忆索引，跨会话沉淀
- **Skills / MCP / CLI**：按项目隔离，支持常见 MCP 与命令行工具接入
- **内嵌浏览器**：Agent 可直接操作的真实浏览器，支持站内登录后的检索与交互
- **内嵌终端**：可见、可打断的终端会话
- **定时任务**：单次、间隔、每日/每周/每月，支持执行窗口与次数上限
- **Agent 平行探索**：从任意一轮输出分叉探索，结论可带回主会话
- **子会话与主会话**：比传统 SubAgent 更干净的上下文边界，可并行、可对抗审查
- **远程接入**：微信、飞书、钉钉、Slack
- **Bots 智能体分身**：具备 SOUL.md 人格、头像与专属隐藏工作区，支持主会话与主题会话、归属 Bot 的定时任务，以及带白名单与计划审批的飞书绑定
- **界面语言**：简体中文 / English，默认跟随系统；切换即时生效，Agent 默认回复语言随界面变化
- **文件预览与编辑**：Markdown 实时编辑，PDF / Word / Excel / PPT 预览

## 面向专业用户的设计

这些能力都与 Agent 打通，可以直接被 Agent 调用，也可以人工操作：

- **Todo 与日程**：任务与时间安排既是你的，也是 Agent 的；可与 macOS 提醒事项、日历双向同步
- **Obsidian**：内置 Obsidian 风格的 Markdown 编辑器与双向链接体验，面向知识管理与研究型工作
- **文件改动**：按轮次查看 Agent 的改动，编程场景展示 Diff，worktree 场景可直接跳转终端
- **worktree 工作流**：基于 Git worktree 的并行开发，会话右侧可查看相对主干的 Diff

界面按三栏组织：左侧是会话与功能入口，中间是与 Agent 交互的主区域，右侧是辅助区域——项目文件、文件改动、文档预览、子会话、浏览器、终端、Obsidian、日程、Todo、Skills 都在这里，服务于中间那一栏的结果质量。

## 下载与安装

从 [GitHub Releases](https://github.com/jansfer/Locus/releases) 获取安装包：

- macOS（Apple Silicon / Intel）：`.dmg`
- Windows（amd64 / arm64）：`.exe` 安装程序
- Ubuntu / Debian（amd64 / arm64）：`.deb`
- Linux（amd64 / arm64）：`.AppImage`

Linux 的安装步骤、安全边界与支持范围见 [Linux 说明](./docs/linux.md)。当前 macOS 安装包未做代码签名，首次打开需在「系统设置 → 隐私与安全性」中手动放行。

> 本项目目前不提供商业版或官方模型渠道。你需要自行准备 AI 供应商的 API Key，在「设置 → 渠道」中配置。

## 从源码运行

需要 [Bun](https://bun.sh) 与 Node.js 24+（打包与原生模块构建使用 Node；不使用 npm / pnpm）。

```bash
bun install
bun run dev          # 开发模式
bun run typecheck    # 类型检查
bun test             # 测试
bun run electron:build
```

打包：

```bash
cd apps/electron
bun run dist:mac     # macOS
bun run dist:win     # Windows
bun run dist:linux   # Linux
```

支持 Windows、macOS 和 Linux 的 amd64 / arm64 原生打包，文件名统一包含版本、系统和 CPU。构建命令、下载选择和自动更新兼容说明见 [打包说明](docs/packaging.md)。

## 与上游 Proma 的差异

本 fork 的改动集中在品牌与分发边界，运行时能力与上游保持一致：

- 应用标识改为 `Locus` / `com.locus.app`，图标、启动页与界面文案全部替换，不再使用上游品牌素材
- 移除指向上游商业版的入口、推广卡片与配套文案
- 自动更新与 Release 检测指向本仓库，不再从上游 Release 拉取
- 启动后约 3 秒检查更新，之后每 15 分钟检查；电脑唤醒或网络恢复时也会检查，自动检查设有 2 分钟冷却且不会重复弹出无更新或网络错误提示
- 星标会话跳过自动归档，仍可手动归档；删除会话时会取消浏览器操作并关闭其全部受管浏览器标签
- 项目支持归档与一键恢复（默认项目除外），文件、会话与后台任务保留；项目列表可按名称或文件夹路径搜索
- 不再请求上游商业 API（`api.proma.cool`），安装包清单改为内置
- 打包产物排除 `docx` / `pdf` / `pptx` / `xlsx` 四个版权归 Anthropic 所有的 Skill；仓库中仍保留这些文件，本地开发可用
- 有意保留的内部标识：`@proma/*` 包名、`~/.proma/` 数据目录、`proma-file://` 协议，以及 User-Agent 的 `Proma/` 前缀（部分第三方渠道按该前缀做服务端白名单校验，改名会导致这些渠道不可用）

## 教程

- [上手指南](./tutorial/tutorial.md)：安装、供应商配置、Chat 与 Agent 的取舍
- [进阶指南](./tutorial/tutorial-v2.md)：文件设计、Skills 工程化、自动任务、远程使用

## 贡献

欢迎修 Bug、补文档、加测试。提交 PR 前请确认：

- 使用 Bun 运行脚本，不混用 npm / pnpm lockfile
- 状态管理使用 Jotai
- 保持本地优先，优先使用配置文件与 JSON / JSONL
- TypeScript 不使用 `any`，对象结构优先 `interface`
- 新增 IPC 时同步修改 shared 类型、main handler、preload bridge 与 renderer 调用
- 影响包行为时递增对应 package 的 patch 版本
- 能用测试覆盖的行为尽量补上测试，尤其是共享逻辑、IPC 契约与持久化格式

## 来源与致谢

Locus 基于 [Proma](https://github.com/proma-ai/Proma) 修改而来。上游由 Erlich Liu 发起并维护，其架构设计、Agent 运行时集成与大量功能实现构成本项目的基础。上游的发布历史与本仓库同源，可通过 `git log` 追溯每一次原始提交的作者与时间。

本仓库不是上游官方项目，上游团队不为本项目的改动负责。

## 许可证

本项目沿用上游的 [GNU Affero General Public License v3.0（AGPL-3.0）](./LICENSE)，完整条款见根目录 `LICENSE` 文件。作为修改版，本项目整体继续以 AGPL-3.0 授权。

- **使用与修改**：允许自由使用、修改、分发，包括商业使用
- **分发义务**：以源码或二进制形式分发时，必须提供与本版本对应的完整源码（含本项目的修改），并保留原始版权声明
- **网络服务**：若通过网络向他人提供修改版的服务，须向这些用户提供获取完整源码的方式
- **衍生作品**：必须继续以 AGPL-3.0 授权

如果你需要将本项目用于无法满足 AGPL-3.0 义务的场景（闭源集成、不公开源码的 SaaS），请与上游权利人联系获取商业许可。相关联系方式见上游仓库。
