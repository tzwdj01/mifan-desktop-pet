/**
 * 设置页 HTML 外壳：左侧固定分区导航 + 右侧内容区，配置页把桌宠与 AI 两块合并在一处。
 *
 * 页面只在本机回环上由 ./server 提供；CSP 是 `style-src 'self'`，所以这里不许出现内联样式，
 * 也不许内联脚本。桌宠配置面板的内容依赖 GET /config，初始只有一句占位文案。
 * 图标走设置页自己的公开资源路径（/standalone-ai/icon.png），内容读自包内 assets/logo.png，
 * 不复制第二份图；不能用插件路由 /logo——浏览器取 favicon 不带 Origin 也不带令牌，会被判成文件来源而 403。
 * 导航项以 `data-tab` 声明，脚本按约定找 `panel-<tab>`，新增分区只需照此加一对按钮与面板。
 * @module dsh-pet/src/standalone/settings-page/chrome
 */

import { BRAND_DISPLAY_NAME, BRAND_PET_NAME } from '../../shared/brand.ts';

/** 设置页 HTML。 */
export const settingsPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${BRAND_DISPLAY_NAME}设置</title><link rel="icon" type="image/png" href="/standalone-ai/icon.png"><link rel="stylesheet" href="/standalone-ai/settings.css">
<script src="/standalone-ai/settings.js" defer></script><script src="/standalone-ai/chat-panel.js" defer></script></head><body>
<main class="shell">
<aside class="side">
<div class="brand"><img class="brandLogo" src="/standalone-ai/icon.png" alt=""><span>${BRAND_DISPLAY_NAME}</span></div>
<nav class="nav" aria-label="设置分区"><div class="navList" role="tablist">
<button type="button" class="navCell" role="tab" id="tab-chat" data-tab="chat" data-title="对话" aria-controls="panel-chat" aria-selected="true"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.4h10a1.1 1.1 0 0 1 1.1 1.1v5.6A1.1 1.1 0 0 1 13 11.2H8.2L5 13.6v-2.4H3a1.1 1.1 0 0 1-1.1-1.1V4.5A1.1 1.1 0 0 1 3 3.4Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg><span class="navLabel">对话</span></button>
<div class="navGroup" id="nav-group-pet">
<button type="button" class="navGroupHead" data-target="nav-sub-pet" aria-controls="nav-sub-pet" aria-expanded="true"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M2.6 4.6h10.8M2.6 11.4h10.8"/><circle cx="6.2" cy="4.6" r="1.6" fill="currentColor" stroke="none"/><circle cx="9.8" cy="11.4" r="1.6" fill="currentColor" stroke="none"/></g></svg><span class="navLabel">桌宠设置</span><svg class="navGroupChevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.2 8 9.8l3.5-3.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
<div class="navSubList" id="nav-sub-pet">
<button type="button" class="navCell navSubCell" role="tab" id="tab-config" data-tab="config" data-section="pet-basic" data-title="桌宠设置 · 宠物与外观" aria-controls="panel-config" aria-selected="false"><span class="navLabel">宠物与外观</span></button>
<button type="button" class="navCell navSubCell" role="tab" id="tab-config-motion" data-tab="config" data-section="pet-motion" data-title="桌宠设置 · 行为与物理" aria-controls="panel-config" aria-selected="false"><span class="navLabel">行为与物理</span></button>
<button type="button" class="navCell navSubCell" role="tab" id="tab-config-voice" data-tab="config" data-section="pet-voice" data-title="桌宠设置 · 语音与快捷键" aria-controls="panel-config" aria-selected="false"><span class="navLabel">语音与快捷键</span></button>
<button type="button" class="navCell navSubCell" role="tab" id="tab-config-brain" data-tab="config" data-section="pet-brain" data-title="桌宠设置 · 记忆与联动" aria-controls="panel-config" aria-selected="false"><span class="navLabel">记忆与联动</span></button>
<button type="button" class="navCell navSubCell" role="tab" id="tab-config-system" data-tab="config" data-section="pet-system" data-title="桌宠设置 · 更新与高级" aria-controls="panel-config" aria-selected="false"><span class="navLabel">更新与高级</span></button>
</div>
</div>
<div class="navGroup" id="nav-group-ai">
<button type="button" class="navGroupHead" data-target="nav-sub-ai" aria-controls="nav-sub-ai" aria-expanded="true"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2 9.4 6l3.8 1.4-3.8 1.4L8 12.6 6.6 8.8 2.8 7.4 6.6 6Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg><span class="navLabel">AI 服务商</span><svg class="navGroupChevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.2 8 9.8l3.5-3.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
<div class="navSubList" id="nav-sub-ai">
<button type="button" class="navCell navSubCell" role="tab" id="tab-ai-chat" data-tab="config" data-section="ai-chat" data-title="AI 服务商 · 对话模型连接" aria-controls="panel-config" aria-selected="false"><span class="navLabel">对话模型连接</span></button>
<button type="button" class="navCell navSubCell" role="tab" id="tab-ai-asr" data-tab="config" data-section="ai-asr" data-title="AI 服务商 · 语音识别（ASR）" aria-controls="panel-config" aria-selected="false"><span class="navLabel">语音识别（ASR）</span></button>
<button type="button" class="navCell navSubCell" role="tab" id="tab-ai-tts" data-tab="config" data-section="ai-tts" data-title="AI 服务商 · 语音合成（TTS）" aria-controls="panel-config" aria-selected="false"><span class="navLabel">语音合成（TTS）</span></button>
</div>
</div>
</div></nav>
<div class="sideFoot">独立模式</div>
</aside>
<div class="main">
<div class="topbar"><h1 class="pageTitle" id="page-title">对话</h1><span class="dirty" id="dirty" hidden>有未保存的改动</span></div>
<div class="options">
<section class="panel" id="panel-config" role="tabpanel" aria-labelledby="tab-config" hidden>
<div class="scroll" id="config-scroll">
<div id="pet-cards"><p class="empty">正在读取本机配置…</p></div>
<div class="footer" id="pet-footer"><p class="status" id="pet-status" role="status" aria-live="polite"></p><button class="btn primary" id="pet-save" type="button" disabled>保存桌宠配置</button></div>
<form id="settings" aria-describedby="privacy">
<div class="card" id="card-ai-chat" data-ai-section="ai-chat"><div class="cardHead"><h2 class="cardTitle">模型连接</h2></div>
<p class="cardHint">独立模式直接连接你配置的模型服务商；所有配置与密钥只保存在当前机器。</p>
<div class="field"><span class="fieldLabel" id="service-label">服务商</span><div id="service-host"></div><p class="fieldHint" id="service-note">选定后自动填好协议与地址，密钥和模型按服务分开保存，换服务不会互相覆盖。自定义服务商没有余额接口。</p></div>
<div class="field"><span class="fieldLabel" id="protocol-label">接口协议</span><div id="protocol-host"></div></div>
<div class="field"><label for="baseUrl">接口地址（Base URL）</label><input id="baseUrl" name="baseUrl" type="url" placeholder="https://example.com/v1" maxlength="2048" spellcheck="false" aria-describedby="endpoint-note"><p class="fieldHint" id="endpoint-note">服务商提供的基础接口地址，支持 HTTP 与 HTTPS，通常以 /v1 结尾。不要把密钥放进地址。</p></div>
<div class="field"><label for="model">模型名称</label><div class="combo" id="model-combo"><input id="model" name="model" type="text" maxlength="200" placeholder="填写或拉取服务商的模型 ID，例如 deepseek-chat" spellcheck="false" aria-describedby="model-note"><button id="model-toggle" class="comboToggle" type="button" aria-label="拉取并选择模型" aria-haspopup="listbox" aria-expanded="false"></button></div><p class="fieldHint" id="model-note">可以直接手填；点右侧箭头向端点拉取可用列表后选择。拉取只用本次填写的地址与密钥，不会保存。</p><p class="status" id="model-result" role="status" aria-live="polite"></p></div>
<div class="field"><label for="apiKey"><span id="key-label">API 密钥</span> <span class="hintInline" id="key-state">尚未读取</span></label><input id="apiKey" name="apiKey" type="password" autocomplete="new-password" maxlength="8192" placeholder="留空保留已保存的密钥" aria-describedby="key-note"><div class="keyActions" id="key-actions" hidden><button id="key-delete" class="btn ghost" type="button">删除已保存的密钥</button></div><p id="key-note" class="fieldHint">密钥只写入本机配置，不会回显。留空会保留这个服务商已保存的那把；要彻底删除请点上面的按钮。</p></div>
<div class="field"><label for="deepseekApiKey">DeepSeek 语音密钥 <span class="hintInline" id="deepseek-key-state">尚未读取</span></label><input id="deepseekApiKey" name="deepseekApiKey" type="password" autocomplete="new-password" maxlength="4096" placeholder="留空保留已保存的密钥" aria-describedby="deepseek-key-note"><div class="keyActions" id="deepseek-key-actions" hidden><button id="deepseek-key-delete" class="btn ghost" type="button">删除已保存的语音密钥</button></div><p id="deepseek-key-note" class="fieldHint">只给 DeepSeek 语音合成与识别用，和上面的对话密钥分开存——对话走别家服务商时也能单独用 DeepSeek 语音。留空则沿用「服务商选 DeepSeek 官方时的那把密钥」。</p></div>
<label class="rowCheck"><input type="checkbox" id="web-search"><span class="rowCheckText"><span class="rowCheckTitle">开启对话联网搜索（DeepSeek 官方）</span><span class="rowCheckHint" id="web-search-note">仅在「服务商」选 DeepSeek 官方且与${BRAND_PET_NAME}对话时自动启用服务端联网搜索，可查任意城市天气预报与实时资料（碎碎念与连接测试不触发）。</span></span></label>
<div class="field"><p class="fieldHint" id="balance-note">余额查询跟随上方服务商，用的是这个服务已保存的那把密钥；自定义服务商没有余额接口。</p><div class="testRow"><button id="balance-btn" class="btn ghost" type="button" disabled>查询余额</button><span id="balance-result" class="status" role="status" aria-live="polite"></span></div></div>
<div class="testRow"><button id="test-btn" class="btn" type="button">测试连接</button><span id="test-result" class="status" role="status" aria-live="polite"></span></div>
</div>
<div class="card" id="card-ai-asr" data-ai-section="ai-asr"><div class="cardHead"><h2 class="cardTitle">语音识别（ASR · OpenAI 兼容 / Chat Audio）</h2></div>
<p class="cardHint">支持标准 Whisper 接口（OpenAI、硅基流动、Groq 或本地 Whisper / FunASR），以及小米 MiMo 等 Chat Audio 音频理解接口。</p>
<label class="rowCheck"><input type="checkbox" id="asr-enabled"><span class="rowCheckText"><span class="rowCheckTitle">启用 OpenAI 兼容语音识别</span><span class="rowCheckHint">开启并在左侧「桌宠设置 → 语音与快捷键 → 语音识别」选择「OpenAI 兼容 (ASR)」即可语音输入（Edge TTS 仅负责语音播报）。</span></span></label>
<div class="field"><span class="fieldLabel" id="asr-preset-label">ASR 预设服务商</span><div id="asr-preset-host"></div><p class="fieldHint" id="asr-preset-note">选定后自动填充请求协议、地址与推荐模型；DeepSeek 官方仅提供对话模型，不提供语音识别。</p></div>
<div class="field"><span class="fieldLabel" id="asr-protocol-label">ASR 协议模式</span><div id="asr-protocol-host"></div><p class="fieldHint">OpenAI / 硅基流动 / Groq / 本地 Whisper 选「标准转写 (/audio/transcriptions)」；小米 MiMo 语音模型选「Chat Audio (/chat/completions)」。</p></div>
<label class="rowCheck"><input type="checkbox" id="asr-use-chat"><span class="rowCheckText"><span class="rowCheckTitle">ASR 地址留空时沿用上方对话模型地址与密钥</span><span class="rowCheckHint">仅当下方 ASR 接口地址留空时才借用对话配置；只要填写了独立 ASR 地址，就绝不会借用上方对话密钥（防止跨站泄漏）。</span></span></label>
<div class="field"><label for="asr-base-url">ASR 接口地址（Base URL）</label><div class="testRow"><input id="asr-base-url" name="asrBaseUrl" type="url" placeholder="https://example.com/v1" maxlength="2048" spellcheck="false"><button id="asr-fill-chat" class="btn ghost" type="button">填入上方对话地址</button></div><p class="fieldHint">填至版本路径即可（如 https://example.com/v1 ），请求时按上方协议模式自动拼接路径。</p></div>
<div class="field"><label for="asr-model">ASR 模型名称</label><input id="asr-model" name="asrModel" type="text" maxlength="200" placeholder="whisper-1" spellcheck="false"><p class="fieldHint">标准转写常见模型：whisper-1 / FunAudioLLM/SenseVoiceSmall；小米 MiMo 推荐 mimo-v2.5-asr。</p></div>
<div class="field"><label for="asr-api-key">ASR 独立 API 密钥 <span class="hintInline" id="asr-key-state">尚未读取</span></label><input id="asr-api-key" name="asrApiKey" type="password" autocomplete="new-password" maxlength="4096" placeholder="留空保留已保存的密钥"><div class="keyActions" id="asr-key-actions" hidden><button id="asr-key-delete" class="btn ghost" type="button">删除已保存的 ASR 密钥</button></div><p class="fieldHint">连接免鉴权本机 Whisper 服务时可留空；云端独立地址请务必填写该服务自己的密钥（不会借用对话 Key）。</p></div>
<div class="testRow"><button id="asr-test-btn" class="btn" type="button">测试语音识别</button><span id="asr-test-result" class="status" role="status" aria-live="polite"></span></div>
</div>
<div class="card" id="card-ai-tts" data-ai-section="ai-tts"><div class="cardHead"><h2 class="cardTitle">自定义语音合成（TTS / 小米 MiMo）</h2></div>
<p class="cardHint">支持小米 MiMo 语音合成（含风格指令与音色克隆）及 OpenAI 兼容 /v1/audio/speech 服务。保存后请在左侧「桌宠设置 → 语音与快捷键 → 音色」选择「自定义音色（小米 MiMo）」即可使用。</p>
<label class="rowCheck"><input type="checkbox" id="tts-enabled"><span class="rowCheckText"><span class="rowCheckTitle">启用自定义语音合成</span><span class="rowCheckHint">开启后配合左侧「桌宠设置 → 语音与快捷键 → 音色」选择「自定义音色（小米 MiMo）」，即可用自定义音色或克隆声线播报。</span></span></label>
<div class="field"><span class="fieldLabel" id="tts-preset-label">TTS 预设服务商</span><div id="tts-preset-host"></div><p class="fieldHint" id="tts-preset-note">选定后自动填充协议、地址、推荐模型与默认音色。</p></div>
<label class="rowCheck"><input type="checkbox" id="tts-use-asr"><span class="rowCheckText"><span class="rowCheckTitle">TTS 地址留空或与 ASR 同源时沿用上方 ASR 地址与密钥</span><span class="rowCheckHint">小米 MiMo Token Plan / 按量密钥同时支持 ASR 与 TTS；若下方填入了其他独立服务地址，则绝不会借用 ASR 密钥。</span></span></label>
<div class="field"><span class="fieldLabel" id="tts-protocol-label">TTS 协议模式</span><div id="tts-protocol-host"></div><p class="fieldHint">小米 MiMo 选「MiMo Chat Audio (/chat/completions)」；标准 OpenAI 或本机兼容服务选「OpenAI 兼容 (/audio/speech)」。</p></div>
<div class="field"><label for="tts-base-url">TTS 接口地址（Base URL）</label><div class="testRow"><input id="tts-base-url" name="ttsBaseUrl" type="url" placeholder="https://example.com/v1" maxlength="2048" spellcheck="false"><button id="tts-fill-asr" class="btn ghost" type="button">填入上方 ASR 地址</button></div><p class="fieldHint">填至版本路径即可（如 https://example.com/v1 ），请求时按协议模式自动拼接子路径。</p></div>
<div class="grid2 gridTight"><div class="field fieldTight"><label for="tts-model">TTS 模型名称</label><input id="tts-model" name="ttsModel" type="text" maxlength="200" placeholder="mimo-v2.5-tts" spellcheck="false"><p class="fieldHint">小米 MiMo 预置音色用 mimo-v2.5-tts，音色克隆自动切为 mimo-v2.5-tts-voiceclone；OpenAI 兼容常用 tts-1。</p></div><div class="field fieldTight"><span class="fieldLabel" id="tts-format-label">输出音频格式</span><div id="tts-format-host"></div><p class="fieldHint">WAV 延迟低且兼容性佳；MP3 缓存体积更小。</p></div></div>
<div class="field"><label for="tts-api-key">TTS 独立 API 密钥 <span class="hintInline" id="tts-key-state">尚未读取</span></label><input id="tts-api-key" name="ttsApiKey" type="password" autocomplete="new-password" maxlength="4096" placeholder="留空保留已保存的密钥（或沿用 ASR 密钥）"><div class="keyActions" id="tts-key-actions" hidden><button id="tts-key-delete" class="btn ghost" type="button">删除已保存的 TTS 密钥</button></div><p class="fieldHint">连接免鉴权本机回环 TTS 服务时可留空；填独立云端地址时请填该服务自己的密钥。</p></div>
<div class="grid2 gridTight"><div class="field fieldTight"><span class="fieldLabel" id="tts-voice-preset-label">预设音色（MiMo / 克隆）</span><div id="tts-voice-preset-host"></div><p class="fieldHint">切为「音色克隆」自动切换克隆模型，选回预设音色自动恢复 mimo-v2.5-tts。</p></div><div class="field fieldTight"><label for="tts-voice">音色标识（Voice ID）</label><input id="tts-voice" name="ttsVoice" type="text" maxlength="200" placeholder="mimo_default" spellcheck="false"><p class="fieldHint">克隆音色填 __clone__ 并上传下方参考音频（会自动切至克隆模型）；OpenAI 兼容可填 alloy 等。</p></div></div>
<div class="field"><label for="tts-style-prompt">风格指令（MiMo Style Prompt，可选）</label><textarea id="tts-style-prompt" name="ttsStylePrompt" maxlength="1000" placeholder="用软萌温柔、元气轻快的少女声线自然亲切地说话"></textarea><p class="fieldHint">仅 MiMo Chat Audio 生效，会作为风格引导随每次合成发送；修改后会自动使旧语音缓存失效。</p></div>
<div class="field"><label for="tts-sample-file">音色克隆参考音频（WAV / MP3，可选）</label><div class="row"><input id="tts-sample-path" type="text" readonly placeholder="尚未上传参考音频"><button id="tts-sample-clear" class="btn ghost" type="button" hidden>清除样本</button></div><div class="testRow"><input id="tts-sample-file" type="file" accept=".wav,.mp3,audio/wav,audio/mpeg"><span id="tts-sample-status" class="status" role="status" aria-live="polite"></span></div><p class="fieldHint">上传 3–10 秒干净干声 WAV/MP3（本地校验后原子保存至数据目录）；MiMo 模式下会自动切至音色克隆与 mimo-v2.5-tts-voiceclone。</p></div>
<div class="testRow"><button id="tts-test-btn" class="btn" type="button">测试并试听</button><span id="tts-test-result" class="status" role="status" aria-live="polite"></span></div>
</div>
<p id="privacy" class="fineprint">所有配置与密钥仅保存在当前机器。</p>
<div class="footer" id="ai-footer"><p class="status" id="status" role="status" aria-live="polite">正在读取本机设置…</p><button id="save" class="btn primary" type="submit" disabled>保存 AI 设置</button></div>
</form>
</div>
</section>
<section class="panel" id="panel-chat" role="tabpanel" aria-labelledby="tab-chat">
<div class="pet-chat-host" id="pet-chat-root"></div>
</section>
</div>
</div>
</main>
<noscript>需要启用 JavaScript 才能保存设置。请从桌宠右键菜单打开本页。</noscript>
</body></html>`;
