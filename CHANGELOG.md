# Changelog

All notable changes to **米饭桌宠（Mifan Desktop Pet）** are documented in this file.

## [1.2.0] - Unreleased

### Added

- **定时与交互式检查更新（Phase A）**：
  - 新增配置项 `updateCheckEnabled`（默认 `true`）与 `updateCheckIntervalHours`（可选 `1 / 3 / 6 / 12 / 24` 小时，默认 `6`），以及忽略版本记录与 `update-state.json` 持久化状态。
  - 首窗（`petIndex === 0`）启动 15 秒后静默检查一次并按设定间隔定时调度；在设置页修改开关或间隔保存后通过 `sections.config` 热生效，无需重启。
  - 发现新版本且未忽略时弹出带交互按钮的气泡（**「前往下载」** / **「忽略此版本」**）；系统托盘菜单、桌面右键菜单与设置页 **「版本与更新」** 卡片均支持随时检查并展示上次检查时间与结果。
- **双端退出与 macOS Dock / 托盘体验（Phase B）**：
  - 独立应用模式下右键米饭菜单末尾新增 **「退出米饭」**，与系统托盘 **「退出」** 共用 `app.quit()` 优雅清理路径。
  - macOS 新增全局开关 `showDockIcon`（默认 `true`），开启时展示 Dock 图标、Dock 右键退出菜单及顶部 **「米饭桌宠」** 应用菜单（支持 `⌘Q` 退出）；支持设置页修改后即时切换。
  - 新增 macOS 菜单栏单色轮廓模板图标（`assets/trayTemplate.png`、`assets/trayTemplate@2x.png`），自动适配系统浅色 / 深色模式与 Retina 屏。
- **双协议语音识别（ASR）与真实语音探针（Phase C）**：
  - 支持 `transcriptions`（`/v1/audio/transcriptions`）与 `chat-audio`（`/v1/chat/completions` 纯音频分段，适配 MiMo `mimo-v2.5-asr`）双协议，并新增 6 项内置 ASR 服务预设与自动协议推断。
  - 强化自定义 ASR 地址与对话 API Key 的严格隔离，避免密钥误借用跨站泄漏；针对 DeepSeek（无官方 ASR）与 MiMo `transcriptions` 404 给出清晰引导提示。
  - 将连通性测试升级为真实中文语音探针 `assets/sound/asr-probe.wav`（「你好米饭」），实测返回文本回显；补充 macOS 麦克风权限检查与可操作报错引导。
- **Codex 多根目录监听与联动遥测（Phase D）**：
  - `codex-watch` 支持 `CODEX_HOME/sessions`、`~/.codex/sessions` 与 `DSH_PET_CODEX_SESSIONS_DIRS` 多根目录去重监听与启动后新建目录自动接管，输出 `[codex-watch]` / `[work-status]` 结构化生命周期与状态迁移日志。
  - 新增只读遥测接口 `GET /dsh-pet-7340/work-status/meta` 并在 `GET /dsh-pet-7340/config/meta` 中汇总 `workStatusMeta`；设置页 **「AI 编程工作状态联动」** 卡片实时展示监听根目录状态、追踪文件数、最近事件时间与来源（`watcher` vs `hook`）。
- **可开关动作包、节日时间窗与专属工作状态动画（Phase E & F）**：
  - 新增 `actionPacks` 配置（`seasons` 四季 / `work` 打工猫 / `mood` 情绪 / `festival` 时节），按磁盘就绪素材动态注入闲置随机、碎碎念、右键菜单动作树与对话动作联动，未就绪素材自动安全跳过。
  - 时节包支持 `'auto' | 'on' | 'off'`，`'auto'` 模式围绕 **春节 / 中秋 / 万圣夜 / 圣诞节 / 跨年** 前后 3 天自动开启；设置页新增 **「扩展动作包与时节联动」** 卡片展示就绪数与命中节日。
  - 6 档 `workStatus` 升级为「专属动作就绪即优先使用、缺失回落默认动作」，并已实装 `#42 工作-歪头思考.webm`（`thinking`）与 `#43 工作-狂敲键盘.webm`（`working`），使内置透明动画达到 **43** 套；支持当「仰睡」三段全齐时自动加入第 2 套睡姿。
  - 配套在开发素材库 `mifan-pet/` 新增 `#57–#74` 提示词、`flow-queue.json`（`#42–#74`）、`prompts/pending-copyable-prompts.md` 与 `scripts/watch_inbox.py`（自动抠像、护眼空洞/蓝边/闭环 QA 质检与入库）。

## [1.1.0] - 2026-11-28

### Added

- 独立化重构「米饭桌面宠物（Mifan Desktop Pet）」，彻底去女仆化，扶正 41 套米饭 VP9 透明动画、12 张米饭表情包、追碗干饭道具、猫爪光标与猫咪点击音效为内置默认资产。
- 增加内置只读 Codex CLI / Desktop 会话监听、通用 `scripts/agent-hook.mjs` / `install-codex-hook.mjs`、OpenAI 兼容 ASR 设置与试听、应用内更新检查提示及双端（macOS / Windows）安装包构建发布工作流。

## [1.0.0] - 2026-11-26

### Added

- 初始独立架构迁移自 `dsh-pet`（MIT），完成米饭角色核心动作与基础桌面运行时适配。
