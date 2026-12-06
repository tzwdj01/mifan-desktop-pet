/**
 * 「AI 服务商」面板：独立模式自己的模型接入配置。
 *
 * 服务商下拉决定对话与余额走哪家；选内置服务时协议、地址、模型按该家的 profile 回填，
 * 密钥与 profile 都按服务商分开保存，换服务不会覆盖别家。密钥只写不回显，请求一律带本次运行的访问令牌。
 * @module dsh-pet/src/standalone/settings-page/script/ai
 */

import { BRAND_PET_NAME } from '../../../shared/brand.ts';

/** 生成 AI 面板片段。 */
export function aiScript(): string {
  return `
const AI_SETTINGS_URL = '/standalone-ai/settings';
const AI_TEST_URL = '/standalone-ai/test';
const AI_TEST_ASR_URL = '/standalone-ai/test-asr';
const AI_TEST_TTS_URL = '/standalone-ai/test-tts';
const AI_TTS_SAMPLE_URL = '/standalone-ai/tts-sample';
const AI_BALANCE_URL = '/standalone-ai/balance';

/** 自定义服务商的固定 id：它没有余额接口。 */
const CUSTOM_SERVICE_ID = 'custom';

/** 服务商目录：首帧只放自定义，读到设置后整份替换成后端下发的目录。 */
let serviceCatalog = [{ id: CUSTOM_SERVICE_ID, label: '自定义', keyName: 'CUSTOM_API_KEY', protocol: 'openai-compatible' }];
/** ASR 预设服务商目录：同样由后端下发，避免在页面里硬编码外部地址。 */
let asrPresetCatalog = [{ id: CUSTOM_SERVICE_ID, label: '自定义', protocol: 'transcriptions', baseUrl: '', model: '', note: '' }];
/** TTS 预设服务商目录：同样由后端下发，避免在页面里硬编码外部地址。 */
let ttsPresetCatalog = [
  { id: 'openai-speech', label: '自定义（OpenAI /v1/audio/speech）', protocol: 'openai-speech', baseUrl: '', model: 'tts-1', voice: 'alloy', note: '' },
];
/** MiMo 预设音色清单：由后端下发。 */
let mimoVoiceCatalog = ['mimo_default', '冰糖', '茉莉', 'Mia', 'Chloe', '苏打', '白桦'];
let ttsPresetSelect = null;
let ttsProtocolSelect = null;
let ttsFormatSelect = null;
let ttsVoicePresetSelect = null;
let activeTtsPreviewAudio = null;
/** 当前服务商，与下拉、密钥框标题、余额按钮同步。 */
let currentService = CUSTOM_SERVICE_ID;
/** 已保存密钥的键名，用于按服务显示「已保存」。 */
let savedKeys = [];
/** 每个服务商各自记住的 profile：协议、地址、模型。 */
let profilesByService = {};

async function aiRequest(method, body) {
  const response = await fetch(AI_SETTINGS_URL, {
    method: method,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: body
      ? { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' }
      : { 'X-DSH-Pet-Token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    if (response.status === 403) throw new Error('打开凭据已失效。请从桌宠菜单重新打开设置。');
    if (response.status === 429) throw new Error('保存过于频繁，请稍等一分钟再试。');
    throw new Error('设置未保存。请检查接口地址、模型名称与密钥，再重试。');
  }
  return response.json();
}

/** 按 id 取服务商条目；未知 id 回落到目录第一项。 */
function serviceInfo(id) {
  for (let i = 0; i < serviceCatalog.length; i++) {
    if (serviceCatalog[i].id === id) return serviceCatalog[i];
  }
  return serviceCatalog[0];
}

/** 取某个服务商的 profile；缺省给一份空白，避免首帧读到 undefined。 */
function profileOf(id) {
  const profile = profilesByService[id];
  if (profile && typeof profile === 'object') return profile;
  return { protocol: 'openai-compatible', baseUrl: '', model: '' };
}

/** 该服务商是否已保存过密钥。 */
function hasSavedKey(id) {
  return savedKeys.indexOf(serviceInfo(id).keyName) >= 0;
}

/** 把该服务商的协议、地址、模型填进表单。 */
function applyProfile(id) {
  const profile = profileOf(id);
  if (protocolSelect) protocolSelect.setValue(String(profile.protocol || 'openai-compatible'));
  byId('baseUrl').value = typeof profile.baseUrl === 'string' ? profile.baseUrl : '';
  byId('model').value = typeof profile.model === 'string' ? profile.model : '';
}

/** 把当前服务商的状态画进密钥框与余额按钮。 */
function paintServiceState() {
  byId('key-label').textContent = serviceInfo(currentService).label + ' API 密钥';
  const saved = hasSavedKey(currentService);
  byId('key-state').textContent = saved ? '已保存 · 不回显' : '尚未设置';
  byId('key-actions').hidden = !saved;
  // 密钥框永远清空：留空表示保留该服务已保存的那把。
  byId('apiKey').value = '';
  byId('apiKey').disabled = false;
  // 自定义服务商没有余额接口；内置服务用的就是它自己那把密钥。
  const balance = byId('balance-btn');
  if (balance) balance.disabled = currentService === CUSTOM_SERVICE_ID;
}

/** 联网搜索说明随所选服务商动态更新：仅 DeepSeek 官方生效。 */
function updateWebSearchHint() {
  const note = byId('web-search-note');
  if (!note) return;
  note.textContent =
    currentService === 'deepseek-official'
      ? '当前服务商为 DeepSeek 官方，与${BRAND_PET_NAME}对话时将自动启用服务端联网搜索，可查任意城市天气预报与实时资料（碎碎念与连接测试不触发）。'
      : '当前服务商为「' + serviceInfo(currentService).label + '」，联网搜索暂不生效；切换回「DeepSeek 官方」时自动生效。';
}

/** 用读到的设置整份刷新面板。 */
function populateAi(data) {
  if (Array.isArray(data.services) && data.services.length) {
    serviceCatalog = data.services;
    if (serviceSelect) {
      serviceSelect.setOptions(
        data.services.map(function (entry) {
          return { value: entry.id, label: entry.label };
        }),
      );
    }
  }
  savedKeys = Array.isArray(data.savedKeys) ? data.savedKeys : [];
  profilesByService = data.profiles && typeof data.profiles === 'object' ? data.profiles : {};
  currentService = typeof data.service === 'string' ? data.service : CUSTOM_SERVICE_ID;
  // 旧后端没有 profiles 时，用平铺字段补一份，面板行为不变。
  if (!profilesByService[currentService]) {
    profilesByService[currentService] = {
      protocol: data.protocol === 'anthropic' ? 'anthropic' : 'openai-compatible',
      baseUrl: typeof data.baseUrl === 'string' ? data.baseUrl : '',
      model: typeof data.model === 'string' ? data.model : '',
    };
  }
  if (serviceSelect) serviceSelect.setValue(currentService);
  applyProfile(currentService);
  paintServiceState();
  const webSearchBox = byId('web-search');
  if (webSearchBox) webSearchBox.checked = data.webSearch === true;
  updateWebSearchHint();
  byId('deepseek-key-state').textContent = data.hasDeepseekKey ? '已保存 · 不回显' : '尚未设置';
  byId('deepseek-key-actions').hidden = data.hasDeepseekKey !== true;
  byId('deepseekApiKey').value = '';
  byId('deepseekApiKey').disabled = false;
  const asr = data.asr && typeof data.asr === 'object' ? data.asr : {};
  const asrProto = asr.protocol === 'chat-audio' ? 'chat-audio' : 'transcriptions';
  if (Array.isArray(data.asrPresets) && data.asrPresets.length) {
    asrPresetCatalog = data.asrPresets;
    if (asrPresetSelect) {
      asrPresetSelect.setOptions(
        data.asrPresets.map(function (entry) {
          return { value: entry.id, label: entry.label };
        }),
      );
    }
  }
  byId('asr-enabled').checked = asr.enabled === true;
  if (asrProtocolSelect) asrProtocolSelect.setValue(asrProto);
  byId('asr-use-chat').checked = asr.useChatConfig !== false;
  byId('asr-base-url').value = typeof asr.baseUrl === 'string' ? asr.baseUrl : '';
  byId('asr-model').value = typeof asr.model === 'string' && asr.model ? asr.model : 'whisper-1';
  if (asrPresetSelect) asrPresetSelect.setValue(matchAsrPresetId(byId('asr-base-url').value));
  byId('asr-key-state').textContent = asr.hasKey ? '已保存 · 不回显' : '尚未设置';
  byId('asr-key-actions').hidden = asr.hasKey !== true;
  byId('asr-api-key').value = '';
  byId('asr-api-key').disabled = false;

  const tts = data.tts && typeof data.tts === 'object' ? data.tts : {};
  const ttsProto = tts.protocol === 'openai-speech' ? 'openai-speech' : 'mimo-chat-audio';
  const ttsFmt = tts.format === 'mp3' ? 'mp3' : 'wav';
  if (Array.isArray(data.ttsPresets) && data.ttsPresets.length) {
    ttsPresetCatalog = data.ttsPresets;
    if (ttsPresetSelect) {
      ttsPresetSelect.setOptions(
        data.ttsPresets.map(function (entry) {
          return { value: entry.id, label: entry.label };
        }),
      );
    }
  }
  if (Array.isArray(data.mimoVoices) && data.mimoVoices.length) {
    mimoVoiceCatalog = data.mimoVoices;
    refreshTtsVoicePresetOptions();
  }
  byId('tts-enabled').checked = tts.enabled === true;
  if (ttsProtocolSelect) ttsProtocolSelect.setValue(ttsProto);
  if (ttsFormatSelect) ttsFormatSelect.setValue(ttsFmt);
  byId('tts-use-asr').checked = tts.useAsrConfig !== false;
  byId('tts-base-url').value = typeof tts.baseUrl === 'string' ? tts.baseUrl : '';
  byId('tts-model').value = typeof tts.model === 'string' && tts.model ? tts.model : 'mimo-v2.5-tts';
  byId('tts-voice').value = typeof tts.voice === 'string' && tts.voice ? tts.voice : 'mimo_default';
  syncTtsVoicePresetFromInput();
  byId('tts-style-prompt').value = typeof tts.stylePrompt === 'string' ? tts.stylePrompt : '';
  const samplePath = typeof tts.referenceAudioPath === 'string' ? tts.referenceAudioPath : '';
  byId('tts-sample-path').value = samplePath;
  byId('tts-sample-clear').hidden = !samplePath;
  if (ttsPresetSelect) ttsPresetSelect.setValue(matchTtsPresetId(byId('tts-base-url').value, ttsProto));
  byId('tts-key-state').textContent = tts.hasKey ? '已保存 · 不回显' : '尚未设置';
  byId('tts-key-actions').hidden = tts.hasKey !== true;
  byId('tts-api-key').value = '';
  byId('tts-api-key').disabled = false;
}

function trimTrailingSlashes(url) {
  let out = String(url || '').trim();
  while (out.endsWith('/')) out = out.slice(0, -1);
  return out.toLowerCase();
}

function matchAsrPresetId(baseUrl) {
  const norm = trimTrailingSlashes(baseUrl);
  if (!norm) return CUSTOM_SERVICE_ID;
  for (let i = 0; i < asrPresetCatalog.length; i++) {
    const entry = asrPresetCatalog[i];
    if (entry.baseUrl && trimTrailingSlashes(entry.baseUrl) === norm) return entry.id;
  }
  return CUSTOM_SERVICE_ID;
}

function onAsrPresetPicked(id) {
  let preset = null;
  for (let i = 0; i < asrPresetCatalog.length; i++) {
    if (asrPresetCatalog[i].id === id) {
      preset = asrPresetCatalog[i];
      break;
    }
  }
  if (!preset) return;
  if (preset.note) byId('asr-preset-note').textContent = preset.note;
  if (preset.id !== CUSTOM_SERVICE_ID) {
    byId('asr-base-url').value = preset.baseUrl || '';
    byId('asr-model').value = preset.model || '';
    if (asrProtocolSelect) asrProtocolSelect.setValue(preset.protocol === 'chat-audio' ? 'chat-audio' : 'transcriptions');
  }
  if (typeof markDirty === 'function') markDirty(true);
}

function matchTtsPresetId(baseUrl, protocol) {
  const norm = trimTrailingSlashes(baseUrl);
  if (norm) {
    for (let i = 0; i < ttsPresetCatalog.length; i++) {
      const entry = ttsPresetCatalog[i];
      if (entry.baseUrl && trimTrailingSlashes(entry.baseUrl) === norm) return entry.id;
    }
  }
  if (protocol === 'openai-speech') return 'openai-speech';
  return ttsPresetCatalog[0] ? ttsPresetCatalog[0].id : 'openai-speech';
}

function onTtsPresetPicked(id) {
  let preset = null;
  for (let i = 0; i < ttsPresetCatalog.length; i++) {
    if (ttsPresetCatalog[i].id === id) {
      preset = ttsPresetCatalog[i];
      break;
    }
  }
  if (!preset) return;
  if (preset.note) byId('tts-preset-note').textContent = preset.note;
  if (ttsProtocolSelect) {
    ttsProtocolSelect.setValue(preset.protocol === 'openai-speech' ? 'openai-speech' : 'mimo-chat-audio');
  }
  if (preset.baseUrl) byId('tts-base-url').value = preset.baseUrl;
  else if (preset.id === 'openai-speech') byId('tts-base-url').value = '';
  if (preset.model) byId('tts-model').value = preset.model;
  if (preset.voice) {
    byId('tts-voice').value = preset.voice;
    syncTtsVoicePresetFromInput();
  }
  if (typeof markDirty === 'function') markDirty(true);
}

function buildTtsVoicePresetOptions() {
  const options = mimoVoiceCatalog.map(function (v) {
    return { value: v, label: v === 'mimo_default' ? 'mimo_default（默认）' : v };
  });
  options.push({ value: '__clone__', label: '音色克隆（__clone__ · 需上传参考音频）' });
  options.push({ value: '__custom__', label: '自定义输入' });
  return options;
}

function refreshTtsVoicePresetOptions() {
  if (!ttsVoicePresetSelect) return;
  ttsVoicePresetSelect.setOptions(buildTtsVoicePresetOptions());
  syncTtsVoicePresetFromInput();
}

function syncTtsVoicePresetFromInput() {
  if (!ttsVoicePresetSelect) return;
  const val = byId('tts-voice').value.trim();
  if (val === '__clone__' || mimoVoiceCatalog.indexOf(val) >= 0) {
    ttsVoicePresetSelect.setValue(val);
  } else {
    ttsVoicePresetSelect.setValue('__custom__');
  }
}

function syncTtsModelForVoice(voiceVal) {
  const proto = ttsProtocolSelect ? ttsProtocolSelect.getValue() : 'mimo-chat-audio';
  if (proto !== 'mimo-chat-audio') return;
  const v = String(voiceVal || '').trim();
  const modelEl = byId('tts-model');
  if (!modelEl) return;
  const curModel = modelEl.value.trim();
  if (v === '__clone__') {
    if (!curModel) modelEl.value = 'mimo-v2.5-tts-voiceclone';
    else if (/^mimo-.*-tts$/i.test(curModel)) modelEl.value = curModel + '-voiceclone';
  } else if (mimoVoiceCatalog.indexOf(v) >= 0) {
    if (/^mimo-.*-tts-voiceclone$/i.test(curModel)) {
      modelEl.value = curModel.replace(/-voiceclone$/i, '');
    }
  }
}

function mountTtsSelects() {
  const presetHost = byId('tts-preset-host');
  if (presetHost) {
    ttsPresetSelect = createSelect(
      ttsPresetCatalog.map(function (entry) {
        return { value: entry.id, label: entry.label };
      }),
      ttsPresetCatalog[0].id,
      function (picked) {
        onTtsPresetPicked(picked);
      },
    );
    ttsPresetSelect.root.firstElementChild.setAttribute('aria-labelledby', 'tts-preset-label');
    presetHost.append(ttsPresetSelect.root);
  }
  const protoHost = byId('tts-protocol-host');
  if (protoHost) {
    ttsProtocolSelect = createSelect(
      [
        { value: 'mimo-chat-audio', label: 'MiMo Chat Audio（/chat/completions）' },
        { value: 'openai-speech', label: 'OpenAI 兼容（/audio/speech）' },
      ],
      'mimo-chat-audio',
      function () {
        if (typeof markDirty === 'function') markDirty(true);
      },
    );
    ttsProtocolSelect.root.firstElementChild.setAttribute('aria-labelledby', 'tts-protocol-label');
    protoHost.append(ttsProtocolSelect.root);
  }
  const fmtHost = byId('tts-format-host');
  if (fmtHost) {
    ttsFormatSelect = createSelect(
      [
        { value: 'wav', label: 'WAV（推荐，低延迟）' },
        { value: 'mp3', label: 'MP3（体积更小）' },
      ],
      'wav',
      function () {
        if (typeof markDirty === 'function') markDirty(true);
      },
    );
    ttsFormatSelect.root.firstElementChild.setAttribute('aria-labelledby', 'tts-format-label');
    fmtHost.append(ttsFormatSelect.root);
  }
  const voicePresetHost = byId('tts-voice-preset-host');
  if (voicePresetHost) {
    ttsVoicePresetSelect = createSelect(buildTtsVoicePresetOptions(), 'mimo_default', function (picked) {
      if (picked !== '__custom__') {
        byId('tts-voice').value = picked;
        syncTtsModelForVoice(picked);
      }
      if (typeof markDirty === 'function') markDirty(true);
    });
    ttsVoicePresetSelect.root.firstElementChild.setAttribute('aria-labelledby', 'tts-voice-preset-label');
    voicePresetHost.append(ttsVoicePresetSelect.root);
  }
}

/** 用户换了服务商：回填该家自己的协议/地址/模型，其余状态跟着走。 */
function onServicePicked(id) {
  currentService = id;
  applyProfile(id);
  // 上一家拉到过的候选不能拿去配这一家。
  forgetModelOptions();
  paintServiceState();
  updateWebSearchHint();
  const result = byId('balance-result');
  if (result) {
    result.className = 'status';
    result.textContent = '';
    result.dataset.ok = '';
    result.dataset.error = '';
  }
  markDirty(true);
}

/** 把余额结果翻成一行可读文案；失败一律说明原因，不显示伪造数字。 */
function describeBalance(data) {
  if (!data || data.ok !== true) {
    if (data && data.reason === 'credential-missing') return '缺少密钥：请先保存所选服务商的 API 密钥。';
    if (data && data.reason === 'unsupported') return '该服务商不提供余额查询。';
    return data && data.message ? '查询失败：' + data.message : '查询失败，请稍后重试。';
  }
  const payload = data.data || {};
  if (data.shape === 'money' && payload.wallets) {
    return payload.wallets
      .map(function (wallet) {
        return wallet.currency + ' ' + wallet.total;
      })
      .join(' / ');
  }
  if (data.shape === 'points') return payload.total + ' ' + payload.unit;
  if (data.shape === 'windows') return '月度已用 ' + payload.monthly + '%';
  return '已取到余额数据。';
}

function wireBalanceQuery() {
  const button = byId('balance-btn');
  const result = byId('balance-result');
  button.addEventListener('click', async () => {
    button.disabled = true;
    result.className = 'status';
    result.dataset.ok = '';
    result.dataset.error = '';
    result.textContent = '正在查询余额…';
    try {
      const response = await fetch(AI_BALANCE_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN },
      });
      if (!response.ok) throw new Error('查询被拒绝（HTTP ' + response.status + '）');
      const data = await response.json();
      const ok = data && data.ok === true;
      if (ok) result.dataset.ok = 'true';
      else result.dataset.error = 'true';
      result.textContent = (ok ? '✓ ' : '✗ ') + describeBalance(data);
    } catch (error) {
      result.dataset.error = 'true';
      result.textContent = '✗ ' + (error && error.message ? error.message : String(error));
    } finally {
      button.disabled = currentService === CUSTOM_SERVICE_ID;
    }
  });
}

function wireKeyDelete(status) {
  byId('key-delete').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '删除已保存的密钥',
      text: '只删除当前服务商的密钥；别家已保存的密钥不受影响。删除后桌宠将无法再用这家调用模型。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, '正在删除密钥…');
    try {
      // 带上服务商：用户可能刚切过来还没保存，服务端要删的必须是他看到的那一家。
      populateAi(await aiRequest('POST', { service: currentService, clearKey: true }));
      setStatus(status, '已删除该服务商的密钥。', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    }
  });
}

function wireDeepseekKeyDelete(status) {
  byId('deepseek-key-delete').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '删除已保存的语音密钥',
      text: '删除后 DeepSeek 语音将不可用，直到重新填写密钥。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, '正在删除语音密钥…');
    try {
      populateAi(await aiRequest('POST', { clearDeepseekKey: true }));
      setStatus(status, '已删除保存的语音密钥。', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    }
  });
}

function wireTest(testBtn, testResult) {
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    testResult.className = 'status';
    testResult.textContent = '正在测试连接，请稍候…';
    const input = {
      protocol: protocolSelect ? protocolSelect.getValue() : 'openai-compatible',
      baseUrl: byId('baseUrl').value.trim(),
      model: byId('model').value.trim(),
      apiKey: byId('apiKey').value.trim(),
    };
    try {
      const response = await fetch(AI_TEST_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await response.json();
      if (data.ok) {
        testResult.className = 'status';
        testResult.dataset.ok = 'true';
        testResult.textContent = '✓ ' + data.message;
        if (data.reply) testResult.textContent += '；回复：' + data.reply;
      } else {
        testResult.className = 'status';
        testResult.dataset.error = 'true';
        testResult.textContent = '✗ ' + (data.message || data.error || '测试失败');
      }
    } catch (error) {
      testResult.className = 'status';
      testResult.dataset.error = 'true';
      testResult.textContent = '✗ 请求异常：' + (error && error.message ? error.message : String(error));
    } finally {
      testBtn.disabled = false;
    }
  });
}

function wireSave(form, save, status) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    save.disabled = true;
    setStatus(status, '正在保存到本机…');
    // 只提交当前服务商这一栏：别家的密钥与 profile 原样留在配置里。
    const keys = {};
    const typed = byId('apiKey').value;
    if (typed) keys[serviceInfo(currentService).keyName] = typed;
    const profiles = {};
    profiles[currentService] = {
      protocol: protocolSelect ? protocolSelect.getValue() : 'openai-compatible',
      baseUrl: byId('baseUrl').value.trim(),
      model: byId('model').value.trim(),
    };
    const input = {
      service: currentService,
      keys: keys,
      profiles: profiles,
      deepseekApiKey: byId('deepseekApiKey').value,
      webSearch: byId('web-search').checked === true,
      asr: {
        enabled: byId('asr-enabled').checked === true,
        protocol: asrProtocolSelect ? asrProtocolSelect.getValue() : 'transcriptions',
        useChatConfig: byId('asr-use-chat').checked === true,
        baseUrl: byId('asr-base-url').value.trim(),
        model: byId('asr-model').value.trim(),
        apiKey: byId('asr-api-key').value,
      },
      tts: {
        enabled: byId('tts-enabled').checked === true,
        protocol: ttsProtocolSelect ? ttsProtocolSelect.getValue() : 'mimo-chat-audio',
        useAsrConfig: byId('tts-use-asr').checked === true,
        baseUrl: byId('tts-base-url').value.trim(),
        model: byId('tts-model').value.trim(),
        voice: byId('tts-voice').value.trim(),
        stylePrompt: byId('tts-style-prompt').value,
        referenceAudioPath: byId('tts-sample-path').value.trim(),
        format: ttsFormatSelect ? ttsFormatSelect.getValue() : 'wav',
        apiKey: byId('tts-api-key').value,
      },
    };
    byId('apiKey').value = '';
    byId('deepseekApiKey').value = '';
    byId('asr-api-key').value = '';
    byId('tts-api-key').value = '';
    try {
      populateAi(await aiRequest('POST', input));
      setStatus(status, '已保存到本机。', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    } finally {
      save.disabled = false;
    }
  });
}

function wireAsrActions(status) {
  byId('asr-fill-chat').addEventListener('click', () => {
    const chatUrl = byId('baseUrl').value.trim();
    if (!chatUrl) {
      setStatus(status, '上方对话接口地址还是空的，请先填写。', 'error');
      return;
    }
    byId('asr-base-url').value = chatUrl;
    if (typeof markDirty === 'function') markDirty(true);
  });
  byId('asr-key-delete').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '删除已保存的 ASR 密钥',
      text: '删除后 OpenAI 兼容语音识别将不再使用这把密钥（若勾选沿用对话密钥则会回落到对话密钥）。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, '正在删除 ASR 密钥…');
    try {
      populateAi(await aiRequest('POST', { clearAsrKey: true }));
      setStatus(status, '已删除保存的 ASR 密钥。', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    }
  });
  const testBtn = byId('asr-test-btn');
  const testResult = byId('asr-test-result');
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    testResult.className = 'status';
    testResult.textContent = '正在测试语音识别连接，请稍候…';
    const input = {
      protocol: asrProtocolSelect ? asrProtocolSelect.getValue() : 'transcriptions',
      baseUrl: byId('asr-base-url').value.trim(),
      model: byId('asr-model').value.trim(),
      apiKey: byId('asr-api-key').value.trim(),
      useChatConfig: byId('asr-use-chat').checked === true,
    };
    try {
      const response = await fetch(AI_TEST_ASR_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await response.json();
      testResult.className = 'status';
      if (data.ok) {
        testResult.dataset.ok = 'true';
        testResult.textContent = '✓ ' + data.message;
      } else {
        testResult.dataset.error = 'true';
        testResult.textContent = '✗ ' + (data.message || data.error || '测试失败');
      }
    } catch (error) {
      testResult.className = 'status';
      testResult.dataset.error = 'true';
      testResult.textContent = '✗ 请求异常：' + (error && error.message ? error.message : String(error));
    } finally {
      testBtn.disabled = false;
    }
  });
}

function wireTtsActions(status) {
  byId('tts-fill-asr').addEventListener('click', () => {
    const asrUrl = byId('asr-base-url').value.trim();
    if (!asrUrl) {
      setStatus(status, '上方 ASR 接口地址还是空的，请先填写或选预设。', 'error');
      return;
    }
    byId('tts-base-url').value = asrUrl;
    if (typeof markDirty === 'function') markDirty(true);
  });
  byId('tts-voice').addEventListener('input', () => {
    syncTtsVoicePresetFromInput();
    syncTtsModelForVoice(byId('tts-voice').value);
    if (typeof markDirty === 'function') markDirty(true);
  });
  for (const dirtyId of ['tts-enabled', 'tts-use-asr']) {
    byId(dirtyId).addEventListener('change', () => {
      if (typeof markDirty === 'function') markDirty(true);
    });
  }
  for (const dirtyId of ['tts-base-url', 'tts-model', 'tts-style-prompt']) {
    byId(dirtyId).addEventListener('input', () => {
      if (typeof markDirty === 'function') markDirty(true);
    });
  }
  byId('tts-key-delete').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '删除已保存的 TTS 密钥',
      text: '删除后自定义语音合成将不再使用这把独立密钥（若勾选沿用 ASR 配置则会回落到 ASR 密钥）。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, '正在删除 TTS 密钥…');
    try {
      populateAi(await aiRequest('POST', { clearTtsKey: true }));
      setStatus(status, '已删除保存的 TTS 密钥。', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    }
  });
  byId('tts-sample-clear').addEventListener('click', async () => {
    setStatus(status, '正在清除参考音频…');
    try {
      populateAi(await aiRequest('POST', { clearTtsSample: true }));
      byId('tts-sample-status').textContent = '';
      setStatus(status, '已清除参考音频样本。', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    }
  });
  const sampleFile = byId('tts-sample-file');
  const sampleStatus = byId('tts-sample-status');
  sampleFile.addEventListener('change', () => {
    const file = sampleFile.files && sampleFile.files[0];
    if (!file) return;
    if (typeof FileReader !== 'function') return;
    sampleStatus.className = 'status';
    sampleStatus.dataset.ok = '';
    sampleStatus.dataset.error = '';
    sampleStatus.textContent = '正在上传参考音频…';
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const resultStr = typeof reader.result === 'string' ? reader.result : '';
        const comma = resultStr.indexOf(',');
        const dataBase64 = comma >= 0 ? resultStr.slice(comma + 1) : resultStr;
        const response = await fetch(AI_TTS_SAMPLE_URL, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileName: file.name, dataBase64: dataBase64 }),
        });
        const data = await response.json();
        if (data && data.ok) {
          byId('tts-sample-path').value = data.path || '';
          byId('tts-sample-clear').hidden = !data.path;
          const proto = ttsProtocolSelect ? ttsProtocolSelect.getValue() : 'mimo-chat-audio';
          sampleStatus.dataset.ok = 'true';
          if (proto === 'mimo-chat-audio') {
            byId('tts-voice').value = '__clone__';
            syncTtsVoicePresetFromInput();
            syncTtsModelForVoice('__clone__');
            sampleStatus.textContent =
              '✓ 已上传 ' +
              data.fileName +
              '（' +
              data.bytes +
              ' B），已自动切换为音色克隆（' +
              byId('tts-model').value.trim() +
              '）';
          } else {
            sampleStatus.textContent = '✓ 已上传 ' + data.fileName + '（' + data.bytes + ' B）';
          }
          if (typeof markDirty === 'function') markDirty(true);
        } else {
          sampleStatus.dataset.error = 'true';
          sampleStatus.textContent = '✗ ' + ((data && data.message) || '上传失败');
        }
      } catch (error) {
        sampleStatus.dataset.error = 'true';
        sampleStatus.textContent = '✗ 上传失败：' + (error && error.message ? error.message : String(error));
      } finally {
        sampleFile.value = '';
      }
    };
    reader.readAsDataURL(file);
  });
  const testBtn = byId('tts-test-btn');
  const testResult = byId('tts-test-result');
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    testResult.className = 'status';
    testResult.dataset.ok = '';
    testResult.dataset.error = '';
    testResult.textContent = '正在合成试听音频，请稍候…';
    const input = {
      protocol: ttsProtocolSelect ? ttsProtocolSelect.getValue() : 'mimo-chat-audio',
      useAsrConfig: byId('tts-use-asr').checked === true,
      baseUrl: byId('tts-base-url').value.trim(),
      model: byId('tts-model').value.trim(),
      voice: byId('tts-voice').value.trim(),
      stylePrompt: byId('tts-style-prompt').value,
      referenceAudioPath: byId('tts-sample-path').value.trim(),
      format: ttsFormatSelect ? ttsFormatSelect.getValue() : 'wav',
      apiKey: byId('tts-api-key').value.trim(),
    };
    try {
      const response = await fetch(AI_TEST_TTS_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await response.json();
      if (data && data.ok) {
        testResult.dataset.ok = 'true';
        testResult.textContent = '✓ ' + data.message;
        if (data.audioBase64 && typeof Audio === 'function') {
          try {
            if (activeTtsPreviewAudio && typeof activeTtsPreviewAudio.pause === 'function') {
              activeTtsPreviewAudio.pause();
            }
            const mime = data.contentType || 'audio/wav';
            activeTtsPreviewAudio = new Audio('data:' + mime + ';base64,' + data.audioBase64);
            const played = activeTtsPreviewAudio.play();
            if (played && typeof played.catch === 'function') {
              played.catch(function () {});
            }
          } catch {
            /* 忽略浏览器音频播放限制 */
          }
        }
      } else {
        testResult.dataset.error = 'true';
        testResult.textContent = '✗ ' + ((data && (data.message || data.error)) || '测试失败');
      }
    } catch (error) {
      testResult.dataset.error = 'true';
      testResult.textContent = '✗ 请求异常：' + (error && error.message ? error.message : String(error));
    } finally {
      testBtn.disabled = false;
    }
  });
}

function wireAiPanel() {
  mountTtsSelects();
  wireModelPicker();
  const status = byId('status');
  wireKeyDelete(status);
  wireDeepseekKeyDelete(status);
  wireTest(byId('test-btn'), byId('test-result'));
  wireBalanceQuery();
  wireAsrActions(status);
  wireTtsActions(status);
  const webSearchBox = byId('web-search');
  if (webSearchBox) {
    webSearchBox.addEventListener('change', () => {
      if (typeof markDirty === 'function') markDirty(true);
    });
  }
  wireSave(byId('settings'), byId('save'), status);
}
`;
}
