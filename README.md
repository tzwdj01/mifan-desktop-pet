# 米饭桌宠（Mifan Desktop Pet）

一只慵懒、贪吃又傲娇的银渐层虎斑小胖猫桌面宠物（支持 macOS Apple Silicon / Intel 与 Windows）。

> **开源声明与致谢**：本项目的核心运行时框架与插件架构基于 MIT 开源项目 [`dsh-pet`](https://github.com/PC2005-cloud/dsh-pet) 进行独立化重构与跨平台适配；项目内的全部角色设定、**41 套透明 VP9 动画、12 张猫猫表情包、追碗干饭道具、猫爪光标、图标与猫叫音效** 均为原创「米饭（Mifan）」专属资产，完全独立于原版角色。详情见 [LICENSE](./LICENSE)。

## 特性亮点

- **41 套全透明 24fps VP9 动画**：待机、转向、拖拽挣扎、5 种点击反应、3 种移动步伐、3 种碎碎念、8 个日常小动作、6 种玩耍、5 种干饭、3 段式睡觉（开始/循环/醒来），以及 5 段接力「吃白饭」追碗玩法。
- **12 张米饭专属表情包**：自动碎碎念与 AI 对话支持按语境配图。
- **能听能说的独立语音体验**：
  - 语音播报（TTS）：内置 Edge 微软中文语音（支持设置页一键试听音色）。
  - 语音识别（ASR）：内置通用 `openai-compatible` multipart `/audio/transcriptions` 接口，支持 SiliconFlow SenseVoice、Groq Whisper、OpenAI Whisper 及各类本地 Whisper 服务，可复用当前对话 AI 地址/密钥，也可单独配置并测试连接。
- **纯本地隐私与防乱飞**：全配置与对话记录仅保存在本机 `~/.dsh/dsh-pet/`，默认锁定当前屏幕活动、沉稳 Q 弹物理手感。

## 安装与首次打开说明

### macOS（`.dmg`）

1. 下载对应架构的安装包（Apple Silicon 选 `MifanPet-mac-arm64.dmg`，Intel 选 `MifanPet-mac-x64.dmg`），将 **MifanPet** 拖入 **Applications（应用程序）**。
2. 由于个人独立发布版未购买 Apple 公证证书，**首次打开**若系统提示「无法验证开发者」或「已损坏」：
   - 方法 A：在「应用程序」里对 `MifanPet` **右键 → 打开 → 仍要打开**；
   - 方法 B：若仍被隔离限制，在终端运行一次：
     ```bash
     xattr -cr /Applications/MifanPet.app
     ```
3. 启动后米饭会出现在桌面右下角，**顶部菜单栏**会出现猫头托盘图标（可随时退出），对米饭**右键**可打开设置、对话、待办、吃白饭与全部 41 个动作。

### Windows（`.exe` / `.zip`）

1. 运行 `MifanPet-win-x64.exe` 安装向导（支持自定义目录与快捷方式），或解压绿色版 `.zip` 后直接运行 `MifanPet.exe`。
2. 因安装包未包含商业代码签名，若 Windows Defender SmartScreen 弹出「Windows 已保护你的电脑」，点击左上角 **「更多信息」→「仍要运行」** 即可。

## 本地开发与构建

```bash
npm install
npm run build        # 构建产物 + 共享逻辑 + TypeScript 类型声明
npm run typecheck    # 严格类型检查
npm test             # 运行单元测试
npm run dist:mac     # 打包 macOS arm64 DMG 与 ZIP
npm run dist:win     # 打包 Windows NSIS EXE 与 ZIP
```
