# Changelog

All notable changes to **米饭桌宠（Mifan Desktop Pet）** are documented in this file.

## [1.4.0] - 2026-12-06

### Added

- **全局语音快捷键与前端 VAD 自动停录 / 自动发送**：
  - 新增桌面端全局语音快捷键（默认 `Alt+Space`，支持设置页自定义与开关），无需打开聊天窗或抢占焦点即可在桌宠气泡内实时录音、`Esc` 一键取消，并在快捷键冲突时给出气泡提示。
  - 新增前端能量检测静音自动停录（支持 `vad` 自动静音停录与 `toggle` 再次按键停录双模式，静音时长 `500–4000ms` 可调）及录音识别完成后自动发送（`voiceAutoSend`）。
- **自定义 TTS 与小米 MiMo 音色克隆（兼容 OpenAI `/v1/audio/speech`）**：
  - 新增自定义语音合成服务（`src/host/voice/builtin-custom-tts.ts`），支持小米 MiMo 音色克隆（上传 3–10 秒 WAV/MP3 音频样本，HTTP 入口放宽至 8 MiB）及任意 OpenAI 兼容 `/v1/audio/speech` 服务，配套连通性测试接口（`POST /standalone-ai/test-tts`）与样本上传接口（`POST /standalone-ai/tts-sample`）。
  - 扩展 Edge 免费音色库（新增 `zh-TW-HsiaoChenNeural`、`en-US-AnaNeural`、`en-US-JennyNeural`，保持默认 `zh-CN-XiaoyiNeural`），并新增手动点击气泡独立语音开关（`voiceManualWhisperEnabled`）。
- **独立版多模态图片附件**：
  - 新增独立版图片附件存储模块（`src/standalone/attachments.ts`，落盘于 `~/.dsh/dsh-pet/`），补齐 OpenAI 与 Anthropic 兼容协议的多模态图文消息拼装，并对非视觉模型返回友好提示；前端粘贴/选图/截图对话端到端打通。
- **Antigravity 会话只读监听器**：
  - 新增被动只读 Antigravity 会话监听器（`src/host/antigravity-watch.ts`），与 Codex 监听共存并在设置页支持独立开关（`antigravityWatchEnabled`）与遥测状态展示。
- **「演示全部动作」全动作轮播模式（桌面端 + 网页端）**：
  - 右键菜单新增「演示全部动作」，按分类与状态顺序轮播所有已就绪动作，并在气泡内提供实时进度展示与控制按钮。
- **两级可折叠设置页导航与功能卡片**：
  - 将设置页侧边栏升级为两级折叠分组导航，新增自定义 TTS / 音色克隆、全局语音快捷键 / VAD / 手动气泡语音、Antigravity 监听开关等配置卡片，完整保留米饭原有中性蓝灰主题、应用内热更新与 DeepSeek 联网搜索设置。
- **1900–2100 年二十四节气天文历法**：
  - 新增精确节气历法模块（`src/host/time-context/solar-terms.ts`），接入时间上下文与 `actionPacks.festival: "auto"`，与米饭现有 6 套节日动画协同生效。
- **本地开发热更新叠加脚本与 Retina `@2x` 猫爪光标**：
  - 新增 `npm run hot-update:apply` / `hot-update:status` / `hot-update:clear`（`scripts/apply-local-hot-update.mjs`），可直接向 `~/.dsh/dsh-pet/hot-update/` 写入本地覆写包免重装调试。
  - 新增统一品牌常量模块（`src/shared/brand.ts`）、GitHub Release 404 更新检查友好提示，以及 64×64 HiDPI 猫爪光标（`assets/pic/cursor-grab@2x.png`、`cursor-grabbing@2x.png` + `image-set`）。

### Fixed

- **修复自定义 TTS 音色样本上传请求体上限冲突**：为 `POST /standalone-ai/tts-sample` 单独放宽 HTTP 请求体上限至 `8 MiB`（`MAX_TTS_SAMPLE_REQUEST_BYTES`），避免 6–10 秒高码率 WAV 样本（Base64 编码后大于 1 MiB）在路由层误触发 `413`。

## [1.3.3] - 2026-12-04

### Added

- **GitHub Release 发布正文自动化**：新增 `scripts/extract-release-notes.mjs` 并在 `.github/workflows/release.yml` 接入，后续每次发版自动从 `CHANGELOG.md` 提取对应版本更新日志并附带热更新/安装指引。

### Fixed

- **均衡瘦版/胖版步行循环轮换并修复旧配置丢失步态池**：
  - 为 `漫游-悠闲猫步` 补全 `lively` 档位适配，并将 `src/shared/roam.ts` 中 `pickWeightedGait` 跨回合重复惩罚从 `0.65` 收紧到 `0.15`（单回合连走仍锁死同一体型不中途切换，回合之间自然轮换瘦版与胖版）。
  - 修复用户旧版 `main-config.jsonc` 含自定义 `animations` 块但缺少 `moves.roam` 时丢失 7 套漫游步态的问题（自动继承内置 `base.animations.moves.roam`）。
- **修复 L 型与不等高多显示器跨屏规划卡死**：
  - 在 `src/shared/roam.ts` 增加 `horizontalCrossSegmentValid` / `verticalCrossSegmentValid` 接缝交点重叠区校验；当宠物处于高屏非重叠区或 `bottom` 模式下较低屏幕底边时，先在当前屏内主动朝接缝与共享重叠带靠拢，再顺滑跨进邻屏，并在桌面漫游驱动加入 `[dsh-pet] roam` 运行诊断日志。

## [1.3.2] - 2026-12-04

### Added

- **应用内增量热更新系统（含 Ed25519 离线验签与自动回滚底座）**：
  - 引入不可变单文件引导层 `lib/app.js`（`src/app/bootstrap.ts`）与核心包 `lib/app-core.js`（`src/app/main.ts`）双段启动架构，统一所有宿主及桌面助手资源读取优先走热更覆写层并透明回落内置包；新版本启动异常或连续未健康就绪时自动回滚，手动安装新版安装包后自动清理旧覆写层。
  - 集成零外部依赖 `MFPK` 增量分包与 `Ed25519` 离线清单验签（`src/host/hot-update/`），纯代码/UI 更新仅需下载约 2 MB 增量代码包，新增或修改素材仅按组下载变动资源包并在跨版本升级时继承未变动覆写层文件。
  - 新增可选 GitHub Release **下载加速镜像开关与 HTTPS 前缀配置**（`updateMirrorEnabled` / `updateMirrorUrl`），镜像校验失败或不可达时自动回退 GitHub 直连；底层运行环境（Electron 主版本等）升级时自动提示前往下载全量包。
  - 在设置页「版本与更新」卡片及桌宠更新提示气泡接入一键热更新、实时下载进度展示与一键重启激活流程，并在 GitHub Actions 发布流水线增加 `build-hot-update` 自动打包签名任务。

## [1.3.1] - 2026-12-04

### Fixed

- **单次连续走路统一体型（消除中途胖瘦交替）**：
  - 在 `src/shared/roam.ts` 新增 `pickRoamBoutGait` 并同步接入 Web 与桌面端，单趟连续漫游回合（`chainLeft > 0`）内严格锁定当前步态与体型轮廓，仅在回到休息、开启新回合或切换节奏档位失效时才轮换下一套步态。
- **支持多显示器跨屏自由走路**：
  - 将默认 `confineToScreen` 改为 `false`（支持设置页热刷新与一键切回单屏锁定）；基于完整显示面板 `panels` 识别上下左右接壤屏缝，在 `full`、`edges`、`bottom` 及害羞躲鼠标模式下均支持平滑跨屏与多点避空洞校验；修复显示器热插拔触发 `relayout` 后漫游停滞及跨屏 DPI `resize` 误回弹问题。

## [1.3.0] - 2026-12-02

### Added

- **全屏自主漫游系统**：
  - 默认开启全屏自由漫游，支持在设置页与桌面右键菜单随时切换开关、活动模式与步伐节奏；编程工作状态激活时自动暂停漫游，任务结束后自动恢复巡游。
- **7 套全屏无缝循环步行动画（内置动画扩充至 81 套）**：
  - 新增 3 套全新生成并完成蓝幕抠像、尺度与脚底基线统一、水平中心稳像及首尾无缝对齐的侧身步行循环（`漫游-悠闲猫步`、`漫游-好奇嗅探走`、`漫游-得意大摇大摆`），连同 4 套重制校准循环（`漫游-小碎步`、`漫游-开心小跑`、`漫游-匍匐挪动`、`漫游-急躁冲刺`）共同接入 `animations.moves.roam`。

### Fixed

- **修复漫游朝向、滑步（太空步）与停走断续问题**：
  - 统一步行素材 `nativeFacing: "left"` 朝向翻转规则，按实测支撑足移速标定每套步态的 `speedPxPerSec` 以消除步伐与位移脱节，并优化巡游衔接节奏使漫游更自然连贯。

## [1.2.3] - 2026-12-01

### Fixed

- **修复配图/动作模板稀释系统联网提示导致跳过搜索的问题**：
  - 修复对话请求在用户消息末尾拼入 `[配图]` / `[动作]` 指令后稀释 `system` 联网提示、导致 `deepseek-flash` 在股票/新闻问答中跳过 `deepseek_web_search` 的问题；在启用 DeepSeek 联网搜索的当轮末尾 `user` 消息追加 `[系统联网核查]` 提醒（不写入记忆文件，纯闲聊不误触发，HTTP 400 自动回落原消息）。

## [1.2.2] - 2026-12-01

### Fixed

- **DeepSeek 联网搜索触发可靠性与日志遥测**：
  - 修复 `deepseek-flash` 在存在既往拒答/闲聊历史时因强制传入 `thinking: { type: 'disabled' }` 导致跳过 `deepseek_web_search`（口头敷衍或未真实检索）的问题，改用保留原生深度思考搜索并将联网请求 `max_tokens` 下限提升至 `4096`。
  - 强化 `DEEPSEEK_WEB_SEARCH_HINT` 系统提示词约束，并在独立模式流式输出日志中记录实际触发的 `toolCalls` 次数、检索关键词 `queries` 及 `fallback` 回落状态。

## [1.2.1] - 2026-12-01

### Added

- **DeepSeek 官方服务端联网搜索（独立模式）**：
  - 在 `standalone-ai.json` 中新增 `webSearch` 配置（默认 `true`，兼容旧配置自动补齐默认值），并在设置页 **「模型连接」** 卡片新增 **「开启对话联网搜索（DeepSeek 官方）」** 开关及动态说明。
  - 仅在交互对话路径且使用 DeepSeek 官方端点时附带 `deepseek_web_search` 服务端工具并注入联网引导提示（`deepseek-flash` / `deepseek-chat` 自动显式关闭思考以免耗尽输出预算，`deepseek-reasoner` 保障输出上限）；碎碎念、梦话、连接测试及 DSH 模式均不触发，且服务端返回 HTTP 400 时自动回落为普通流式对话。
- **Antigravity（反重力）全局生命周期 Hook 支持**：
  - 改造 `scripts/agent-hook.mjs` 新增 `--antigravity` 模式，兼容 Antigravity `camelCase` 生命周期载荷（`SessionStart` / `PreInvocation` / `PostToolUse` / `PostInvocation` / `Stop`），支持工具动作中文映射、多步工具循环防抖、`USER_CANCELED` 清理回空闲及标准 `{}` stdout 契约，同时保持原有 Claude / Codex `snake_case` 完全兼容。
  - 新增 `scripts/install-antigravity-hook.mjs`（支持 `--dry-run` / `--uninstall` / `--target`）一键安全合并写入 `~/.gemini/config/hooks.json` 并自动备份，刻意不挂接 `PreToolUse` 以免影响用户原有工具审批策略；配套补全 `scripts/tests/agent-hook.test.mjs` 单元测试。

## [1.2.0] - 2026-11-30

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
- **可开关动作包、节日时间窗与全量 74 套专属动作动画（Phase E & F）**：
  - 新增 `actionPacks` 配置（`seasons` 四季 / `work` 打工猫 / `mood` 情绪 / `festival` 时节），按磁盘就绪素材动态注入闲置随机、碎碎念、右键菜单动作树与对话动作联动，未就绪素材自动安全跳过。
  - 时节包支持 `'auto' | 'on' | 'off'`，`'auto'` 模式围绕 **春节 / 中秋 / 万圣夜 / 圣诞节 / 跨年** 前后 3 天自动开启；设置页新增 **「扩展动作包与时节联动」** 卡片展示就绪数与命中节日。
  - 6 档 `workStatus` 专属动作已全套实装（**6/6**）：`工作-歪头思考`（`thinking`）、`工作-狂敲键盘`（`working`）、`工作-整理爪印`（`result`）、`工作-揣手等审批`（`waiting`）、`工作-撒花庆祝`（`success`）、`工作-炸毛冒汗`（`error`）；第 2 套睡姿 **「仰睡」** 三段（`仰睡-开始`、`仰睡-循环`、`仰睡-起来`）与 **四季（6/6）、打工猫（6/6）、情绪（6/6）、时节（6/6）** 四套动作包共计 **24 支** 已全部内置就绪，内置透明 VP9 动画扩充至 **74** 套（基础 41 套 + 新增 33 套）。
  - 配套在开发素材库 `mifan-pet/` 新增 `#57–#74` 提示词、`flow-queue.json`（`#42–#74` 全部已处理）、`tools-genai/generate_omni_batch.mjs`（官方 Gemini API `gemini-omni-1.2-flash` 720p/8s 批量生成）、`scripts/_fast_floodfill.c`（C 加速零偏差泛洪抠像）与 `scripts/watch_inbox.py`（自动抠像、护眼空洞/蓝边/闭环 QA 质检与入库）。

## [1.1.0] - 2026-11-28

### Added

- 独立化重构「米饭桌面宠物（Mifan Desktop Pet）」，彻底去女仆化，扶正 41 套米饭 VP9 透明动画、12 张米饭表情包、追碗干饭道具、猫爪光标与猫咪点击音效为内置默认资产。
- 增加内置只读 Codex CLI / Desktop 会话监听、通用 `scripts/agent-hook.mjs` / `install-codex-hook.mjs`、OpenAI 兼容 ASR 设置与试听、应用内更新检查提示及双端（macOS / Windows）安装包构建发布工作流。

## [1.0.0] - 2026-11-26

### Added

- 初始独立架构迁移自 `dsh-pet`（MIT），完成米饭角色核心动作与基础桌面运行时适配。
