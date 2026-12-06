<div align="center">

<img src="assets/logo.png" width="112" height="112" alt="米饭桌宠图标" />

# 米饭桌宠 · Mifan Desktop Pet

**一只住在你桌面上的银渐层虎斑小胖猫 —— 慵懒、贪吃、偶尔傲娇，陪你摸鱼与打工。**

[![Release](https://img.shields.io/github/v/release/tzwdj01/mifan-desktop-pet?color=e88b5a&label=Release)](https://github.com/tzwdj01/mifan-desktop-pet/releases/latest)
![macOS](https://img.shields.io/badge/macOS-arm64%20%7C%20x64-111111?logo=apple&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-x64%20NSIS%20%7C%20ZIP-0078D4?logo=windows&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-4caf50.svg)](./LICENSE)
[![Based on dsh-pet](https://img.shields.io/badge/Based%20on-dsh--pet-6e7781)](https://github.com/PC2005-cloud/dsh-pet)

[⬇️ 下载最新版安装包（macOS / Windows）](https://github.com/tzwdj01/mifan-desktop-pet/releases/latest) · [💻 Codex 编程陪伴](#-ai-编程陪伴联动codex--ccswitch--通用-hook) · [🎭 动作与表情图鉴](#-动态效果精选预览) · [🎙️ AI 与语音配置](#-能听能说的独立-ai-与语音体验) · [🛠️ 本地开发](#️-本地开发与构建)

</div>

> **开源声明与致谢**：本项目的核心桌面运行时与插件架构基于 MIT 开源项目 [`dsh-pet`](https://github.com/PC2005-cloud/dsh-pet) 进行独立化重构与跨平台适配；仓库内的全部角色设定、**81 套透明 VP9 动画（含基础日常、全屏无缝漫游步态、两套三段式睡觉、6 档工作状态与 4 套扩展动作包）、12 张猫猫表情包、追碗干饭道具、猫爪光标、应用图标与猫咪点击音效** 均为原创「米饭（Mifan）」专属资产，完全独立于原版角色。详情见 [LICENSE](./LICENSE)。

---

## 🐱 认识「米饭」

<table>
<tr>
<td width="280" align="center">
  <img src="assets/main-character.png" width="240" alt="米饭标准立绘" />
  <br />
  <sub><b>米饭（Mifan）</b> · 2D 彩铅水彩绘本风</sub>
</td>
<td>

- **品种与特征**：银渐层虎斑英国短毛胖猫，深棕色柔和描边、奶油白胸毛、粗条纹长尾巴、明亮嫩黄绿圆眼。
- **核心性格**：极度慵懒、干饭积极分子、带点小脾气；碎碎念 20 字以内短促自然，自带傲娇猫味。
- **默认声音**：微软 Edge 中文女声 `edge/zh-CN-XiaoyiNeural`（活泼软萌，免密钥离线缓存，支持设置页一键试听）。
- **物理手感**：支持拖拽拎起（悬空挣扎）、Q 弹抛掷回弹，默认开启**多显示器跨屏自主漫游**与单趟步行统一体型控制（支持设置页/菜单随时切换开关、单屏锁定、活动范围与步伐节奏，工作状态联动时自动暂停并在任务完成后继续漫游）。
- **经典睡梦台词**：
  - _「哈啊……本喵先眯一会儿，别踢我屁股。」_
  - _「别戳圆肚子，正在充电中……」_
  - _「唔……谁在喊本喵？小鱼干呢？」_

</td>
</tr>
</table>

---

## 🎬 动态效果精选预览

> 以下为 `assets/webm/` 内置 81 套透明 24fps VP9 动画的实录精选（桌面上无底色，完全透明悬浮贴合壁纸与窗口）：

<table>
<tr>
<td align="center" width="25%">
  <img src="docs/previews/idle-breath.gif" alt="待机呼吸" width="100%" /><br />
  <b>待机呼吸</b><br />
  <sub>日常微喘与眨眼待机</sub>
</td>
<td align="center" width="25%">
  <img src="docs/previews/click-belly.gif" alt="翻肚皮求摸" width="100%" /><br />
  <b>点击 · 翻肚皮求摸</b><br />
  <sub>轻点触发随机撒娇反应</sub>
</td>
<td align="center" width="25%">
  <img src="docs/previews/knead.gif" alt="原地踩奶" width="100%" /><br />
  <b>小动作 · 原地踩奶</b><br />
  <sub>爪爪交替轻踩解压摸鱼</sub>
</td>
<td align="center" width="25%">
  <img src="docs/previews/play-yarn.gif" alt="拍毛线球" width="100%" /><br />
  <b>玩耍 · 拍毛线球</b><br />
  <sub>玩具光点出现再消散</sub>
</td>
</tr>
<tr>
<td align="center" width="25%">
  <img src="docs/previews/eat-can.gif" alt="大口吃猫罐头" width="100%" /><br />
  <b>干饭 · 大口吃猫罐头</b><br />
  <sub>埋头炫完鲜肉罐头</sub>
</td>
<td align="center" width="25%">
  <img src="docs/previews/baifan-rice.gif" alt="干饭-吃大碗白饭" width="100%" /><br />
  <b>玩法 · 吃大碗白饭</b><br />
  <sub>内置 5 段接力追饭演出</sub>
</td>
<td align="center" width="25%">
  <img src="docs/previews/keyboard.gif" alt="踩键盘捣乱" width="100%" /><br />
  <b>玩耍 · 踩键盘捣乱</b><br />
  <sub>假装帮你改完这行代码</sub>
</td>
<td align="center" width="25%">
  <img src="docs/previews/sleep-loop.gif" alt="睡觉-循环" width="100%" /><br />
  <b>三段式睡觉循环</b><br />
  <sub>呼噜睡觉，戳肚子抗议</sub>
</td>
</tr>
</table>

<details>
<summary><b>展开查看内置全量 81 套动作清单（与 <code>assets/config.jsonc</code> 与 <code>actionPacks</code> 完全同步）</b></summary>

| 分类                   | 数量 | 动作名称                                                                                                                                                                                        |
| ---------------------- | :--: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **待机 / 转向 / 拖拽** |  3   | `待机呼吸`、`东张西望转向`、`悬空挣扎`                                                                                                                                                          |
| **点击互动反应**       |  5   | `点击-蹭蹭开心`、`点击-嫌弃飞机耳`、`点击-翻肚皮求摸`、`点击-吓一跳炸毛`、`点击-打呼噜眯眼`                                                                                                     |
| **自主漫游步伐**       |  10  | 全屏无缝循环：`漫游-悠闲猫步`、`漫游-好奇嗅探走`、`漫游-得意大摇大摆`、`漫游-小碎步`、`漫游-开心小跑`、`漫游-匍匐挪动`、`漫游-急躁冲刺`；起停步行：`慢吞吞挪步`、`小碎步急走`、`懒洋洋匍匐挪动` |
| **碎碎念气泡演出**     |  3   | `碎碎念-歪头喵喵`、`碎碎念-趴桌叹气`、`碎碎念-晃尾巴吐槽`                                                                                                                                       |
| **日常小动作**         |  8   | `打哈欠伸懒腰`、`舔毛洗脸`、`原地踩奶`、`抖耳朵甩头`、`揣手手发呆`、`后腿挠痒痒`、`缩成猫条打盹`、`假装优雅照镜子`                                                                              |
| **玩耍与捣乱**         |  6   | `拍毛线球`、`钻纸箱`、`扑红点激光`、`玩逗猫棒`、`追自己尾巴转圈`、`踩键盘捣乱`                                                                                                                  |
| **干饭与零食**         |  5   | `干饭吃小鱼干`、`舔猫条`、`大口吃猫罐头`、`偷喝牛奶沾胡子`、`啃猫草发呆`                                                                                                                        |
| **三段式睡觉（两套）** |  6   | 趴睡（`睡觉-开始`、`睡觉-循环`、`睡觉-起来`）+ 仰卧露肚皮（`仰睡-开始`、`仰睡-循环`、`仰睡-起来`）                                                                                              |
| **专属工作状态**       |  6   | `工作-歪头思考`、`工作-狂敲键盘`、`工作-整理爪印`、`工作-揣手等审批`、`工作-撒花庆祝`、`工作-炸毛冒汗`                                                                                          |
| **「吃白饭」追碗接力** |  5   | `干饭-开心小跑`、`干饭-侧身急躁跑`、`干饭-期待开饭`、`干饭-吃大碗白饭`、`干饭-啃饭团`                                                                                                           |
| **扩展包 · 四季**      |  6   | `四季-春天扑蝴蝶`、`四季-夏天吹风扇摊平`、`四季-秋天踩落叶`、`四季-冬天钻被窝`、`四季-春日晒太阳打滚`、`四季-冬日捧热茶暖爪`                                                                    |
| **扩展包 · 打工猫**    |  6   | `打工-戴眼镜看屏幕`、`打工-开会打瞌睡`、`打工-下班伸懒腰`、`打工-摸鱼被抓`、`打工-端咖啡续命`、`打工-准点打卡冲刺`                                                                              |
| **扩展包 · 情绪**      |  6   | `情绪-委屈撇嘴`、`情绪-得意摇尾`、`情绪-生闷气背对`、`情绪-撒娇翻滚`、`情绪-星星眼崇拜`、`情绪-震惊石化`                                                                                        |
| **扩展包 · 时节**      |  6   | `节日-过年讨红包`、`节日-中秋赏月`、`节日-圣诞红帽`、`节日-万圣南瓜灯`、`节日-堆雪人玩雪`、`节日-跨年放烟花`                                                                                    |

</details>

### 🎭 可开关动作包与时节联动（v1.2.0）

- **配置式 `actionPacks`（24 支已全部内置）**：在 `assets/config.jsonc` 内置 **四季（6）**、**打工猫（6）**、**情绪（6）** 与 **时节（6）** 四个扩展动作包（全部素材均已随库提供，共 81 套内置动画），可在设置页 **「扩展动作包与时节联动」** 卡片中一键开关；启用的动作会自动并入闲置随机、碎碎念、右键菜单动作树与对话动作联动。
- **节日 ±3 天自动启用**：时节包默认设为 `auto`，围绕 **春节、中秋、万圣夜、圣诞节、跨年** 前后 3 天自动解锁应景动作（亦支持手动设为「始终开启」或「关闭」）。
- **自定义二创工作流**：支持配合素材仓库 `mifan-pet` 的 Gemini API 批量生成与 `scripts/watch_inbox.py` 自动抠蓝幕、做护眼/蓝边/闭环 QA 并拓展更多自定义 `.webm` 动作。

---

## 🖼️ 12 张米饭专属表情包图鉴

开启 AI 对话或自动碎碎念后，米饭会根据当时语境自动挑选配图发在气泡与聊天窗口中（可在右键菜单「配图」中自由开关单个表情）：

<table>
<tr>
<td align="center" width="25%">
  <img src="assets/memes/%E5%9B%B0%E6%AD%BB%E5%96%B5.png" width="120" alt="困死喵" /><br />
  <b>困死喵</b><br /><sub>犯困 / 熬夜 / 想睡觉</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E5%B9%B2%E9%A5%AD%E4%B8%AD.png" width="120" alt="干饭中" /><br />
  <b>干饭中</b><br /><sub>饿了 / 开餐 / 真香时刻</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E5%B0%8F%E9%B1%BC%E5%B9%B2%E5%91%A2.png" width="120" alt="小鱼干呢" /><br />
  <b>小鱼干呢</b><br /><sub>撒娇讨食 / 求投喂</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E7%BF%BB%E7%99%BD%E7%9C%BC.png" width="120" alt="翻白眼" /><br />
  <b>翻白眼</b><br /><sub>无语 / 嫌弃吐槽</sub>
</td>
</tr>
<tr>
<td align="center" width="25%">
  <img src="assets/memes/%E9%A3%9E%E6%9C%BA%E8%80%B3%E7%94%9F%E6%B0%94.png" width="120" alt="飞机耳生气" /><br />
  <b>飞机耳生气</b><br /><sub>炸气嘴硬 / 小脾气</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E8%B4%B4%E8%B4%B4%E8%B9%AD%E8%B9%AD.png" width="120" alt="贴贴蹭蹭" /><br />
  <b>贴贴蹭蹭</b><br /><sub>夸奖 / 心情超好撒娇</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E8%BA%BA%E5%B9%B3%E6%91%86%E7%83%82.png" width="120" alt="躺平摆烂" /><br />
  <b>躺平摆烂</b><br /><sub>摊成猫饼 / 拒绝加班</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E7%82%B8%E6%AF%9B%E5%90%93%E4%B8%80%E8%B7%B3.png" width="120" alt="炸毛吓一跳" /><br />
  <b>炸毛吓一跳</b><br /><sub>突发惊吓 / 出 Bug 了</sub>
</td>
</tr>
<tr>
<td align="center" width="25%">
  <img src="assets/memes/%E8%A3%85%E6%AD%BB%E5%85%85%E7%94%B5.png" width="120" alt="装死充电" /><br />
  <b>装死充电</b><br /><sub>电量耗尽 / 已读不回</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E6%91%B8%E6%91%B8%E8%82%9A%E7%9A%AE.png" width="120" alt="摸摸肚皮" /><br />
  <b>摸摸肚皮</b><br /><sub>心情放松 / 求顺毛</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E6%8F%A3%E6%89%8B%E6%89%8B%E7%9B%AF.png" width="120" alt="揣手手盯" /><br />
  <b>揣手手盯</b><br /><sub>冷静围观 / 催进度</sub>
</td>
<td align="center" width="25%">
  <img src="assets/memes/%E5%90%83%E9%A5%B1%E9%A5%B1%E6%89%93%E5%97%9D.png" width="120" alt="吃饱饱打嗝" /><br />
  <b>吃饱饱打嗝</b><br /><sub>心满意足 / 收工惬意</sub>
</td>
</tr>
</table>

---

## 🍚 彩蛋玩法与交互细节

<table>
<tr>
<td align="center" width="16%">
  <img src="assets/pic/baifan/bowl-full.png" width="76" alt="满碗白饭" /><br />
  <sub>满碗白饭</sub>
</td>
<td align="center" width="16%">
  <img src="assets/pic/baifan/bowl-empty.png" width="76" alt="吃光见底碗" /><br />
  <sub>空猫碗</sub>
</td>
<td align="center" width="16%">
  <img src="assets/pic/baifan/rice-ball.png" width="76" alt="海苔小鱼饭团" /><br />
  <sub>小鱼干饭团</sub>
</td>
<td align="center" width="16%">
  <img src="assets/pic/cursor-grab.png" width="44" alt="悬停猫爪光标" /><img src="assets/pic/cursor-grabbing.png" width="44" alt="抓住猫爪光标" /><br />
  <sub>猫爪手势光标</sub>
</td>
<td align="center" width="16%">
  <img src="assets/pic/notify-done.png" width="56" alt="米饭完成通知徽章" /><br />
  <sub>任务完成通知</sub>
</td>
<td align="center" width="16%">
  <img src="assets/pic/notify-error.png" width="56" alt="米饭告警通知徽章" /><br />
  <sub>异常提醒通知</sub>
</td>
</tr>
</table>

- **「吃白饭」追碗迷你玩法**：点击菜单「吃白饭」会在桌面放下香喷喷的米饭猫碗，米饭会按 `开心小跑 → 侧身急躁跑 → 期待开饭 → 埋头干饭 → 啃饭团` 追过来炫完。
- **专属听觉与手感**：点击米饭带柔和猫咪轻叫音效（`click-duck.wav` 路由已替换为自然猫叫）；鼠标移入即切换成软萌猫爪光标；右键菜单支持随时 **点播已就绪动作**、**查询实时天气**、**管理桌面待办事项**、**切换三段式睡觉**，并在独立应用模式下支持末尾 **「退出米饭」** 与 macOS Dock / `⌘Q` 退出。

---

## 🎙️ 能听能说的独立 AI 与语音体验

在桌面右键米饭（或 `Cmd + 左键` / 右键 → **「打开米饭设置」**）即可打开纯本地设置面板，所有配置与 API 密钥仅保存在本机 `~/.dsh/dsh-pet/`：

- **对话模型连接**：原生支持 **OpenAI 兼容**、**Anthropic 兼容**、**DeepSeek 官方**、**opencode Go** 与 **commandcode**；支持一键拉取模型列表与连接自检。选中 **DeepSeek 官方** 时默认开启设置页 **「开启对话联网搜索（DeepSeek 官方）」** 开关（可查任意城市天气预报与实时资料，碎碎念与连接测试不触发）。
- **语音播报（TTS）**：内置微软 **Edge 免费音色**（默认晓伊，含多款中英文备选，免密钥离线缓存）以及 **自定义 TTS / 小米 MiMo 音色克隆**（支持上传 3–10 秒样本音频、兼容 OpenAI `/v1/audio/speech`），设置页支持一键连通性测试、音色试听与手动点击气泡独立语音开关。
- **语音识别（ASR · 双协议）与全局语音快捷键**：同时支持标准 `/v1/audio/transcriptions` 与 `chat-audio` 纯音频 `/v1/chat/completions`（如小米 MiMo `mimo-v2.5-asr`），内置 6 项一键预设与真实中文语音探针 `asr-probe.wav`；支持全局快捷键（默认 `Alt+Space`）无焦点气泡录音、前端能量检测静音自动停录（VAD）与自动发送。
- **多模态看图对话**：独立版聊天支持粘贴、选图与截屏发送图片附件（原生适配 OpenAI / Anthropic 兼容视觉模型）。

---

## 💻 AI 编程陪伴联动（Codex + ccswitch / 通用 Hook）

米饭现已默认开启 **「工作状态联动」**（可在设置页单只宠物卡片中随时开关），并内置两种零侵入接入方式：

### 1. Codex（ChatGPT App / Codex CLI / T3 Code + ccswitch）免配置开箱即用

- 启动 `MifanPet` 后，内置只读监听器支持 `CODEX_HOME/sessions`、`~/.codex/sessions/` 与 `DSH_PET_CODEX_SESSIONS_DIRS` 多根目录去重监听 `rollout-*.jsonl` 的实时追加事件，并在 `GET /dsh-pet-7340/work-status/meta` 与设置页 **「AI 编程工作状态联动」** 卡片实时展示监听根目录、追踪文件数、最近事件时间与来源（`watcher` vs `hook`）：
  - **开始思考 / 深度推理**（`thinking`）→ `工作-歪头思考` 专属思考动画与气泡
  - **执行命令 / 编辑文件 / 调用工具**（`working`）→ `工作-狂敲键盘` 专属打字动画 + 工具名提示
  - **工具返回整理结果**（`result`）→ `工作-整理爪印` 专属整理盖章动画与提示
  - **等待审批 / 用户输入**（`waiting`）→ `工作-揣手等审批` 专属揣手凝视动画与确认气泡
  - **任务顺利完成 / 中断报错**（`success` / `error`）→ `工作-撒花庆祝` / `工作-炸毛冒汗` 专属反馈（15 秒后自动回空闲）
- **完全不改动 `~/.codex/config.toml`**：保留用户原有的 `notify`（如 ChatGPT Computer Use）配置，也完全不受 `ccswitch` 切换模型服务商/中转站影响；启动时会自动跳过历史旧会话，不会重放旧气泡。

### 2. 通用外部 Hook 脚本（其他 Coding Agent / 自定义工作流）

应用启动后会自动导出本机端口与进程能力令牌到 `~/.dsh/dsh-pet/standalone-runtime.json`，仓库内置零依赖脚本 [`scripts/agent-hook.mjs`](./scripts/agent-hook.mjs)：

```bash
# 手动触发/测试 6 档状态与清除回空闲
node scripts/agent-hook.mjs thinking "正在分析问题…"
node scripts/agent-hook.mjs working "正在重构接口"
node scripts/agent-hook.mjs result "单测跑通啦"
node scripts/agent-hook.mjs waiting "等你确认下一步"
node scripts/agent-hook.mjs success "全部搞定！"
node scripts/agent-hook.mjs error "编译报错需要看看"
node scripts/agent-hook.mjs clear
```

- 支持通过标准输入解析 Codex / Claude / Antigravity Hooks（`UserPromptSubmit` / `PreToolUse` / `PostToolUse` / `Notification` / `Stop`，以及 Antigravity `camelCase` 生命周期 `PreInvocation` / `PostToolUse` / `PostInvocation` / `Stop`）JSON 事件，可使用可选助手 `node scripts/install-codex-hook.mjs`（同样不改 `config.toml`）或 `node scripts/install-antigravity-hook.mjs` 一键接入 Antigravity 全局 `~/.gemini/config/hooks.json`。桌面未启动或超时时自动以退出码 `0` 静默返回，绝不阻塞主流程。

---

## 🔄 应用内检查更新 & macOS 菜单栏体验

- **定时 + 手动检查更新**：首窗启动 15 秒后静默检查一次并支持在设置页 **「版本与更新」** 卡片配置周期（`1 / 3 / 6 / 12 / 24` 小时）或关闭自动检查；每个新版本仅提醒一次，交互气泡提供 **「前往下载」** 与 **「忽略此版本」**；托盘菜单与右键菜单均保留 **「检查更新」** 入口，绝不后台静默下载。
- **macOS Dock 与高分屏模板托盘**：支持 `showDockIcon` 开关程序坞图标与顶部应用菜单（含 `⌘Q` 与 Dock 右键退出），并内置浅色 / 深色自适应单色模板托盘图标（`trayTemplate.png` / `@2x`）。

---

## 📦 下载安装与使用指南

> 完整更新记录见 [CHANGELOG.md](./CHANGELOG.md)。前往 [**GitHub Releases 页面**](https://github.com/tzwdj01/mifan-desktop-pet/releases/latest) 下载对应系统的最新版安装包：

### macOS（Apple Silicon `arm64` / Intel `x64`）

1. M1 / M2 / M3 / M4 芯片下载 `MifanPet-mac-arm64.dmg`，Intel 芯片下载 `MifanPet-mac-x64.dmg`（亦提供 `.zip`）。
2. 双击 `.dmg`，将 **MifanPet** 拖入 **Applications（应用程序）** 文件夹。
3. 由于个人开源版未购买 Apple 商业公证证书，**首次打开**若系统提示「无法验证开发者」或「已损坏」：
   - **方法 A（终端一条命令永久解锁，推荐）**：
     ```bash
     xattr -cr /Applications/MifanPet.app
     ```
   - **方法 B**：在「应用程序」中对 **MifanPet** **按住 Control + 点击（右键）→ 打开 → 仍要打开**。
4. 启动后米饭会出现在桌面右下角，**顶部菜单栏**会出现猫头托盘图标（可随时退出），对米饭**右键**或按 `Cmd + 左键` 即可打开「米饭设置」。

### Windows（`x64` 安装向导 / 绿色免安装版）

1. 下载 `MifanPet-win-x64.exe` 安装向导（支持自选安装目录、桌面与开始菜单快捷方式 **「米饭桌宠」**，以及控制面板规范卸载），或下载 `MifanPet-win-x64.zip` 解压即用。
2. 因开源版本未做商业代码签名，若首次运行弹出 Windows Defender SmartScreen「Windows 已保护你的电脑」，点击 **「更多信息」→「仍要运行」** 即可。

### 常用快捷键

| 操作 / 按键             | 说明                                                                   |
| ----------------------- | ---------------------------------------------------------------------- |
| `Alt + Space`           | 全局语音对话快捷键（无焦点气泡录音、VAD 自动停录、自动发送，可自定义） |
| `Cmd + 左键` / 右键菜单 | 打开「米饭设置」（AI 模型 / ASR / TTS 克隆 / 快捷键 / 动作与表情管理） |
| `L` 键                  | 打开与米饭对话窗口（支持语音识别、文字、图片附件、表情配图与动作联动） |
| `D` 键                  | 打开桌面待办事项与定时语音提醒                                         |
| `Z` 键                  | 哄米饭进入三段式睡觉 / 唤醒米饭                                        |
| 左键拖拽                | 拎起米饭（触发悬空挣扎），松手按速度产生 Q 弹抛掷与边缘回弹            |

---

## 🛠️ 本地开发与构建

> 环境要求：Node.js `>= 22.12.0`（推荐 Node 24）。

```bash
git clone https://github.com/tzwdj01/mifan-desktop-pet.git
cd mifan-desktop-pet
npm ci

npm run build          # 构建宿主/客户端/独立应用产物与 TypeScript 类型声明
npm run typecheck      # 严格类型检查
npm run lint           # ESLint 代码规范检查
npm test               # 运行全量单元测试
npm run prepack        # 完整预检（含 OpenAPI 契约、循环依赖、打包资产对齐检查）

npm run dist:mac       # 在 macOS 上本地打包 arm64 DMG 与 ZIP
npm run dist:win       # 打包 Windows NSIS EXE 与 ZIP

npm run hot-update:apply   # 将本地构建覆写到 ~/.dsh/dsh-pet/hot-update/ 免重装体验
npm run hot-update:status  # 查看本地热更新覆写状态
npm run hot-update:clear   # 清除本地热更新覆写并回落安装包内置版本
```

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源；核心桌面框架与宿主通信协议致谢上游项目 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)。
