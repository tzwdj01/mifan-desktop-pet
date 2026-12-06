/**
 * 「桌宠配置」面板的全局部分：开关、语音、外观、物理、移动端、对话模型与落盘位置。
 *
 * 全部读写 state.globals（main 条目的全局字段），由 ./pets 的保存一并提交。
 * 卡片按 builder 数组返回，渲染时机由 ./pets 决定——这里不自己找容器。
 * @module dsh-pet/src/standalone/settings-page/script/globals
 */

import { BRAND_PET_NAME } from '../../../shared/brand.ts';

const FONT_LABELS: Record<string, string> = {
  candy: '软糖体（内置）',
  yahei: '微软雅黑 / 苹方',
  youyuan: '幼圆',
  kaiti: '楷体',
  simsun: '宋体',
  comic: '漫画体',
  system: '系统默认',
};

/** 生成全局卡片片段。 */
export function globalsScript(): string {
  return `
function globalCardSpecs() {
  return [
    { section: 'pet-basic', build: globalFlagsCard },
    { section: 'pet-basic', build: fontCard },
    { section: 'pet-motion', build: roamCard },
    { section: 'pet-motion', build: actionPacksCard },
    { section: 'pet-motion', build: motionCard },
    { section: 'pet-motion', build: physicsCard },
    { section: 'pet-voice', build: voiceCard },
    { section: 'pet-brain', build: modelCard },
    { section: 'pet-brain', build: memoryCard },
    { section: 'pet-brain', build: environmentCard },
    { section: 'pet-brain', build: codexBridgeCard },
    { section: 'pet-system', build: updateCard },
    { section: 'pet-system', build: advancedCard },
  ];
}

function globalCards() {
  return globalCardSpecs().map((spec) => spec.build);
}

function actionPacksCard() {
  const packs = (state.globals && state.globals.actionPacks) || {};
  const keys = Object.keys(packs);
  const metaList = state.meta && Array.isArray(state.meta.actionPacksMeta) ? state.meta.actionPacksMeta : [];
  const metaById = {};
  for (const item of metaList) {
    if (item && item.id) metaById[item.id] = item;
  }
  const controls = [];
  if (keys.length === 0) {
    controls.push(make('p', { class: 'empty', text: '当前条目未定义 actionPacks 动作包。' }));
  } else {
    for (const key of keys) {
      const pack = packs[key];
      if (!pack || typeof pack !== 'object') continue;
      const meta = metaById[key];
      const total = Array.isArray(pack.actions) ? pack.actions.length : 0;
      const ready = meta && Number.isFinite(meta.ready) ? meta.ready : 0;
      const holidayNote = meta && meta.matchedHoliday ? ' · 当前命中节日窗：' + meta.matchedHoliday : '';
      const emptyNote = ready === 0 ? '（暂未入库动画，放入素材后自动解锁）' : '';
      const hint = '已就绪 ' + ready + '/' + total + ' 个动作' + holidayNote + emptyNote;
      const title = String(pack.label || key) + '动作包';
      if (key === 'festival' || typeof pack.enabled === 'string') {
        const mode = typeof pack.enabled === 'string' ? pack.enabled : pack.enabled ? 'on' : 'off';
        controls.push(
          selectField(
            'g-pack-' + key,
            title,
            mode,
            [
              { value: 'auto', label: '自动（主要节日 ±3 天与二十四节气 ±1 天）' },
              { value: 'on', label: '始终开启' },
              { value: 'off', label: '关闭' },
            ],
            (value) => {
              pack.enabled = value;
            },
            hint,
          ),
        );
      } else {
        controls.push(
          toggleRow(
            'g-pack-' + key,
            title,
            hint,
            pack.enabled === true,
            (value) => {
              pack.enabled = value;
            },
          ),
        );
      }
    }
  }
  controls.push(
    make('p', {
      class: 'fieldHint',
      text: '已启用的动作包会自动并入闲置随机、碎碎念、右键菜单动作树与对话动作联动；「工作状态」6 档与「仰睡」第 2 套睡姿也会在对应素材就绪后自动升级。',
    }),
  );
  return card('扩展动作包与时节联动', '按主题开关动作包；缺少尚未生成的素材时会自动跳过或回落默认动作，绝不播放报错。', controls);
}

function setGlobal(key, value) {
  state.globals[key] = value;
}

function globalFlagsCard() {
  const g = state.globals;
  return card('全局开关', '对所有宠物生效；保存后立即写盘。', [
    toggleRow('g-notify', '系统通知', '对话完成、生成失败、权限申请等事件弹出系统通知。', g.notificationsEnabled, (value) => setGlobal('notificationsEnabled', value)),
    toggleRow('g-notify-focused', '前台聚焦时也提醒', '开着本页、窗口在前台时照样弹通知、照样播报工作状态语音。默认关闭。', g.notifyWhenFocused, (value) => setGlobal('notifyWhenFocused', value)),
    toggleRow('g-click', '点击音效', '点击宠物时播放内置音效。', g.clickSoundEnabled, (value) => setGlobal('clickSoundEnabled', value)),
    toggleRow('g-whisper-image', '碎碎念配图', '碎碎念时允许模型挑一张表情包。', g.whisperImageEnabled, (value) => setGlobal('whisperImageEnabled', value)),
    toggleRow('g-chat-image', '对话配图', '对话时把表情包清单交给模型按语境选图。', g.chatImageEnabled, (value) => setGlobal('chatImageEnabled', value)),
    toggleRow('g-chat-anim', '对话动作联动', '对话时让模型挑一个动作当场表演。', g.chatAnimationEnabled, (value) => setGlobal('chatAnimationEnabled', value)),
    toggleRow('g-confine', '锁定在当前屏幕', '默认关闭（多显示器下支持跨屏走路与抛掷）；开启后抛掷与自主漫游只在当前所在的这块屏幕里活动。', g.confineToScreen, (value) => setGlobal('confineToScreen', value)),
    toggleRow('g-tray', '系统托盘图标', '桌面模式常驻托盘；关掉后只能从任务栏找回。', g.trayEnabled, (value) => setGlobal('trayEnabled', value)),
    toggleRow(
      'g-dock-icon',
      '在程序坞（Dock）显示图标',
      '仅 macOS：显示 Dock 图标与顶部应用菜单（支持右键 Dock 与 ⌘Q 退出）；关闭后仅留菜单栏托盘与宠物右键退出。',
      g.showDockIcon,
      (value) => setGlobal('showDockIcon', value),
    ),
  ]);
}

function roamCard() {
  const g = state.globals;
  return card(
    '屏幕自由漫游',
    '让${BRAND_PET_NAME}在屏幕上自由溜达（多屏模式下默认支持跨屏走动，可在下方「锁定在当前屏幕」开关控制）；进入任务工作状态（思考 / 执行 / 等待）时自动暂停，等任务完成后继续走。单宠勾选「固定位置」时停在原地。',
    [
      toggleRow(
        'g-roam-enabled',
        '启用屏幕自由漫游',
        '默认开启全屏自由乱走；也可在${BRAND_PET_NAME}右键菜单里随时临时暂停或切换模式。',
        g.roam.enabled,
        (value) => {
          g.roam = Object.assign({}, g.roam, { enabled: value });
        },
      ),
      selectField(
        'g-roam-mode',
        '漫游模式',
        g.roam.mode,
        [
          { value: 'full', label: '全屏自由乱走' },
          { value: 'edges', label: '绕边巡游（避开屏幕中央）' },
          { value: 'bottom', label: '仅底边散步' },
        ],
        (value) => {
          g.roam = Object.assign({}, g.roam, { mode: value });
        },
        '随时可切换；点击页面底部「保存」后写入配置并立即生效。',
      ),
      selectField(
        'g-roam-pace',
        '活跃度',
        g.roam.pace,
        [
          { value: 'slow', label: '佛系慢走' },
          { value: 'normal', label: '正常溜达' },
          { value: 'lively', label: '撒欢乱跑' },
        ],
        (value) => {
          g.roam = Object.assign({}, g.roam, { pace: value });
        },
      ),
      toggleRow(
        'g-roam-avoid-cursor',
        '害羞躲鼠标',
        '关闭时（默认）：鼠标移到${BRAND_PET_NAME}身上会自动停下，方便点击、摸摸或右键；开启后：鼠标靠近时${BRAND_PET_NAME}会害羞小跑躲开一小段距离（带冷却时间，仍可点到）。',
        g.roam.avoidCursor,
        (value) => {
          g.roam = Object.assign({}, g.roam, { avoidCursor: value });
        },
      ),
    ],
  );
}

function environmentCard() {
  const g = state.globals;
  const feedback = make('p', { class: 'fieldHint', text: '', hidden: true });
  const show = (text) => {
    feedback.textContent = text;
    feedback.hidden = false;
  };
  const input = make('input', { type: 'text', id: 'g-env-city', value: g.environmentCity || '' });
  input.placeholder = '留空 = 自动定位';
  input.addEventListener('input', () => {
    setGlobal('environmentCity', input.value);
    markDirty(true);
    feedback.hidden = true;
  });
  // 检测走宿主已有的环境查询（不带 pet = 纯查询，不点亮气泡），把 IP 定位结果回填。
  // 必带 fresh=1：不带就会读到 10 分钟内的缓存定位，用户点了检测却拿到旧城市。
  // 必带 ip=1：不带就会把配置里已填的城市原样回显，检测按钮等于没作用。
  // 回填后不自动保存——用户可能还要改，统一走页面底部的保存。
  const detect = button('检测', () => {
    detect.textContent = '检测中…';
    detect.disabled = true;
    callApi('POST', '/environment?fresh=1&ip=1')
      .then((facts) => {
        if (!facts || typeof facts.city !== 'string' || !facts.city) {
          show('宿主没有返回城市（IP 定位失败），请手动填写。');
          return;
        }
        input.value = facts.city;
        setGlobal('environmentCity', facts.city);
        markDirty(true);
        show('已填入：' + facts.city + '（点保存生效）');
      })
      .catch((error) => show('检测失败：' + (error && error.message ? error.message : String(error))))
      .finally(() => {
        detect.textContent = '检测';
        detect.disabled = false;
      });
  });
  return card('环境与定位', '天气查哪座城市。留空 = 按出口 IP 自动定位；填了城市名就按它查。', [
    fieldRow('g-env-city', '城市', make('div', { class: 'row' }, [input, detect]), '填城市名即可，「扬州」和「扬州市」都行。'),
    feedback,
  ]);
}

function formatHotkeyAccelerator(e) {
  if (!e) return null;
  const key = String(e.key || '');
  const code = String(e.code || '');
  if (key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return '';
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'CapsLock', 'NumLock', 'ScrollLock'].includes(key)) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) {
    const plat = typeof navigator !== 'undefined' ? (navigator.platform || navigator.userAgent || '') : '';
    mods.push(/mac/i.test(plat) ? 'Command' : 'Super');
  }
  let mainKey = '';
  if (code === 'Space' || key === ' ') mainKey = 'Space';
  else if (/^Key([A-Z])$/.test(code)) mainKey = code.slice(3);
  else if (/^Digit([0-9])$/.test(code)) mainKey = code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) mainKey = code;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) mainKey = key.toUpperCase();
  else if (code === 'ArrowUp' || key === 'ArrowUp') mainKey = 'Up';
  else if (code === 'ArrowDown' || key === 'ArrowDown') mainKey = 'Down';
  else if (code === 'ArrowLeft' || key === 'ArrowLeft') mainKey = 'Left';
  else if (code === 'ArrowRight' || key === 'ArrowRight') mainKey = 'Right';
  else if (code === 'Backquote') mainKey = '\`';
  else if (code === 'Minus') mainKey = '-';
  else if (code === 'Equal') mainKey = '=';
  else if (code === 'BracketLeft') mainKey = '[';
  else if (code === 'BracketRight') mainKey = ']';
  else if (code === 'Backslash') mainKey = '\\\\';
  else if (code === 'Semicolon') mainKey = ';';
  else if (code === 'Quote') mainKey = "'";
  else if (code === 'Comma') mainKey = ',';
  else if (code === 'Period') mainKey = '.';
  else if (code === 'Slash') mainKey = '/';
  else if (['Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown'].includes(key)) mainKey = key;
  else if (key === 'Enter') mainKey = 'Return';
  else if (key.length === 1 && !/[\\x00-\\x1f\\x7f]/.test(key)) mainKey = key.toUpperCase();
  if (!mainKey) return null;
  if (mods.length === 0 && !/^F([1-9]|1[0-9]|2[0-4])$/.test(mainKey)) return null;
  return mods.concat([mainKey]).join('+');
}

function voiceHotkeyField(g) {
  const input = make('input', { type: 'text', id: 'g-voice-hotkey', value: g.voiceHotkey || 'Alt+Space' });
  input.readOnly = true;
  input.placeholder = '点击后按下快捷键组合（如 Alt+Space、F8）';
  input.addEventListener('keydown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const acc = formatHotkeyAccelerator(e);
    if (acc === '') {
      if (typeof input.blur === 'function') input.blur();
      return;
    }
    if (!acc) return;
    input.value = acc;
    setGlobal('voiceHotkey', acc);
    markDirty(true);
  });
  const resetBtn = button('恢复默认 Alt+Space', () => {
    input.value = 'Alt+Space';
    setGlobal('voiceHotkey', 'Alt+Space');
    markDirty(true);
  });
  resetBtn.id = 'g-voice-hotkey-reset';
  return fieldRow(
    'g-voice-hotkey',
    '快捷键按键',
    make('div', { class: 'row' }, [input, resetBtn]),
    '点击输入框后直接按下快捷键组合（支持 Alt+Space、Ctrl+Shift+V、F8 等）；录音期间按 Esc 可取消。',
  );
}

function voiceCard() {
  const g = state.globals;
  // 运行时目录优先：宿主注册了 Edge / DeepSeek 就都列出来；拉不到回落构建期的内置清单
  const voices = state.voiceOptions && state.voiceOptions.length > 0
    ? state.voiceOptions
    : VOICES.map((voice) => ({ id: voice.id, name: voice.name, tag: voice.tag, provider: voice.provider }));
  const speechProviders = state.speechProviders || [];
  return card('语音', '语音播报与语音输入设置；音色、识别实现与音量共用。', [
    toggleRow('g-voice', '对话回复语音播报', '开启后，每次对话回复都会自动朗读（不影响碎碎念）。', g.voiceEnabled, (value) => setGlobal('voiceEnabled', value)),
    toggleRow('g-voice-manual-whisper', '手动碎碎念语音播报', '开启后，右键菜单或斜杠命令主动触发的碎碎念也会念出来。', g.voiceManualWhisperEnabled, (value) => setGlobal('voiceManualWhisperEnabled', value)),
    selectField('g-voice-name', '音色', g.voiceName, voices.map((voice) => ({ value: voice.id, label: voice.name + (voice.tag ? ' · ' + voice.tag : ''), group: voice.provider })), (value) => setGlobal('voiceName', value)),
    voicePreviewRow(),
    numberField('g-voice-volume', '音量（0–1）', g.voiceVolume, (value) => setGlobal('voiceVolume', clampNumber(value, 0, 1, 1)), { min: 0, max: 1, step: 0.05 }),
    toggleRow('g-voice-whisper', '定时碎碎念语音播报', '开启后，后台每隔一段时间自动生成的碎碎念也会念出来。', g.voiceWhisperEnabled, (value) => setGlobal('voiceWhisperEnabled', value)),
    toggleRow('g-voice-todo', '待办提醒也念出来', '到点的待办提醒念出来。', g.voiceTodoEnabled, (value) => setGlobal('voiceTodoEnabled', value)),
    toggleRow('g-voice-notify', '通知播报', '任务完成、出错、等你确认时念一句配置的工作状态文案；页面被藏起来也照样念。', g.voiceNotifyEnabled, (value) => setGlobal('voiceNotifyEnabled', value)),
    selectField('g-speech-provider', '语音识别', g.speechProvider, speechProviders.map((item) => ({ value: item.id, label: item.name })), (value) => setGlobal('speechProvider', value), '按住录音或使用全局语音快捷键后交给哪个实现转写。提示：Edge TTS 仅负责「文字转语音播报」，不包含语音识别；启用「OpenAI 兼容 (ASR)」后请在左侧「AI 服务商 → 语音识别（ASR）」填好接口与独立密钥。'),
    toggleRow('g-voice-hotkey-enabled', '全局语音输入快捷键', '无需打开对话窗或切换焦点，随时按下快捷键直接对${BRAND_PET_NAME}说话并发送。', g.voiceHotkeyEnabled, (value) => setGlobal('voiceHotkeyEnabled', value)),
    voiceHotkeyField(g),
    selectField(
      'g-voice-hotkey-mode',
      '快捷键录音模式',
      g.voiceHotkeyMode,
      [
        { value: 'vad', label: '模式 A：按一下开说，停顿自动发送（推荐）' },
        { value: 'toggle', label: '模式 B：再按一次结束并发送' },
      ],
      (value) => setGlobal('voiceHotkeyMode', value),
    ),
    numberField(
      'g-voice-silence-ms',
      '停顿自动发送判定时长（ms）',
      g.voiceSilenceMs,
      (value) => setGlobal('voiceSilenceMs', Math.round(clampNumber(value, 500, 4000, 1200))),
      { min: 500, max: 4000, step: 100, hint: '模式 A 下说完停顿多久自动结束并发送（500–4000 ms，默认 1200 ms）。' },
    ),
    toggleRow('g-voice-auto-send', '语音识别完成后自动发送（无需按回车）', '同时作用于悬停 M 与对话窗话筒；开启后识别出文字会立即发送。', g.voiceAutoSend, (value) => setGlobal('voiceAutoSend', value)),
  ]);
}

let activeVoicePreview = null;
let activeVoicePreviewUrl = '';

function voicePreviewRow() {
  const result = make('span', { class: 'status', id: 'g-voice-preview-result', role: 'status', 'aria-live': 'polite' });
  const btn = make('button', { type: 'button', class: 'btn', id: 'g-voice-preview', text: '试听当前音色' });
  const stopActive = () => {
    if (activeVoicePreview) {
      try {
        activeVoicePreview.pause();
      } catch {}
      activeVoicePreview = null;
    }
    if (activeVoicePreviewUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(activeVoicePreviewUrl);
      activeVoicePreviewUrl = '';
    }
  };
  btn.addEventListener('click', async () => {
    stopActive();
    btn.disabled = true;
    setStatus(result, '正在合成试听音频…');
    try {
      const response = await fetch(API + '/voice/speak', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: '喵～你好呀，我是${BRAND_PET_NAME}，今天也要一起摸鱼吗？',
          voice: state.globals.voiceName || DEFAULT_VOICE_ID,
        }),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => null);
        throw new Error((err && (err.message || err.error)) || 'HTTP ' + response.status);
      }
      const blob = await response.blob();
      if (typeof Audio !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        setStatus(result, '已生成音频，但当前环境不支持试听播放。', 'ok');
        return;
      }
      const url = URL.createObjectURL(blob);
      activeVoicePreviewUrl = url;
      const audio = new Audio(url);
      audio.volume = clampNumber(state.globals.voiceVolume, 0, 1, 1);
      activeVoicePreview = audio;
      audio.addEventListener('ended', () => {
        stopActive();
        setStatus(result, '试听完成。', 'ok');
      });
      audio.addEventListener('error', () => {
        stopActive();
        setStatus(result, '音频播放失败。', 'error');
      });
      await audio.play();
      setStatus(result, '正在播放试听…', 'ok');
    } catch (error) {
      setStatus(result, '试听失败：' + (error && error.message ? error.message : String(error)), 'error');
    } finally {
      btn.disabled = false;
    }
  });
  return make('div', { class: 'testRow' }, [btn, result]);
}

const FONT_LABELS = ${JSON.stringify(FONT_LABELS)};

function fontCard() {
  const g = state.globals;
  return card('外观与字体', '气泡、悬浮提示与对话窗共用的字体。', [
    selectField('g-font-family', '字体', g.font.family, FONT_IDS.map((id) => ({ value: id, label: FONT_LABELS[id] || id })), (value) => { g.font = Object.assign({}, g.font, { family: value }); }),
    numberField('g-font-size', '字号（px）', g.font.size, (value) => { g.font = Object.assign({}, g.font, { size: clampNumber(value, 4, 200, 21) }); }, { min: 4, max: 200, step: 1, hint: '只影响气泡与悬浮提示，对话窗字号不变。' }),
    toggleRow('g-font-follow', '字号随宠物大小缩放', '关掉后恒为上面的字号，不随窗口尺寸变化。', g.font.followPet, (value) => { g.font = Object.assign({}, g.font, { followPet: value }); }),
  ]);
}

function physicsCard() {
  const g = state.globals;
  return card('拖拽与抛掷手感', '所有宠物共用；数值改动保存后生效。', [
    make('div', { class: 'grid2' }, [
      numberField('g-gravity', '重力加速度（px/s²）', g.physics.gravity, (value) => { g.physics = Object.assign({}, g.physics, { gravity: clampNumber(value, 0, 10000, 1400) }); }, { min: 0, max: 10000, step: 10 }),
      numberField('g-restitution', '碰壁弹性（0–1）', g.physics.restitution, (value) => { g.physics = Object.assign({}, g.physics, { restitution: clampNumber(value, 0, 1, 0.78) }); }, { min: 0, max: 1, step: 0.01 }),
    ]),
    make('div', { class: 'grid2' }, [
      numberField('g-friction', '接触面摩擦（/s）', g.physics.groundFriction, (value) => { g.physics = Object.assign({}, g.physics, { groundFriction: clampNumber(value, 0, 30, 2.5) }); }, { min: 0, max: 30, step: 0.1 }),
      numberField('g-power', '总力度', g.physics.throwPower, (value) => { g.physics = Object.assign({}, g.physics, { throwPower: clampNumber(value, 0.1, 5, 1) }); }, { min: 0.1, max: 5, step: 0.1 }),
    ]),
    toggleRow('g-ceiling', '顶部反弹', '关掉后上方没有边界，抛掷可以飞出屏幕顶部。', g.physics.ceilingBounce !== false, (value) => { g.physics = Object.assign({}, g.physics, { ceilingBounce: value }); }),
    toggleRow('g-collide', '宠物互相碰撞', '飞行中的宠物撞到其它宠物时按动量弹开。', g.physics.petCollision !== false, (value) => { g.physics = Object.assign({}, g.physics, { petCollision: value }); }),
    toggleRow('g-spring', '弹簧跟手', '开（默认）= 拖拽时用弹簧追指针，有一点延迟、手感柔和；关 = 刚性实时跟随，宠物直接贴住鼠标。不影响甩出力度。', g.physics.dragSpring !== false, (value) => { g.physics = Object.assign({}, g.physics, { dragSpring: value }); }),
  ]);
}

function motionCard() {
  const g = state.globals;
  const weights = g.animationWeights;
  const actionId = 'g-motion-action';
  const actionValue = () => String(Math.max(0, 100 - weights.idle - weights.turn - weights.move));
  const syncAction = () => {
    const node = byId(actionId);
    if (node) node.value = actionValue();
  };
  const weightField = (key, label) =>
    numberField('g-motion-' + key, label, weights[key], (value) => {
      const others = weights.idle + weights.turn + weights.move - weights[key];
      const max = Math.max(0, 100 - others);
      weights[key] = Math.round(Math.min(Math.max(value, 0), max));
      syncAction();
    }, { min: 0, max: 100, step: 1 });
  return card('动作频率', '四个框：待机 / 转向 / 移动可改，随机动作自动算（= 100 − 其余三项）。所有宠物共用；pet pack 可在自己种类文件里覆盖。', [
    make('div', { class: 'grid2' }, [
      weightField('idle', '待机（%）'),
      weightField('turn', '转向（%）'),
      weightField('move', '移动（%）'),
      numberField(actionId, '随机动作（%，自动）', actionValue(), () => {}, { min: 0, max: 100, step: 1, readOnly: true }),
    ]),
  ]);
}

function modelCard() {
  const g = state.globals;
  return card('对话上下文', '模型与接入方式在「AI 服务商」页配置；这里管对话保留多少上下文。', [
    make('div', { class: 'grid2' }, [
      numberField('g-memory', '对话记忆轮数', g.chatMemoryRounds, (value) => setGlobal('chatMemoryRounds', Math.round(clampNumber(value, 0, 100, 0))), { min: 0, max: 100, step: 1, hint: '0 表示不带历史。' }),
      numberField('g-image-limit', '配图张数上限', g.chatImageLimit, (value) => setGlobal('chatImageLimit', Math.round(clampNumber(value, 0, 50, 0))), { min: 0, max: 50, step: 1, hint: '0 表示不限制。' }),
    ]),
  ]);
}

function memoryCard() {
  const g = state.globals;
  const memoryProviders = state.memoryProviders || [];
  const isPowerContext = g.memory.provider === POWERCONTEXT_ID;
  // PowerContext 的参数只属于它：选中别家时整块隐藏。用 hidden 切换而不是整卡重渲染——
  // 重渲染会把正在输入的光标位置丢掉。
  const details = make('div', { class: 'grid2', hidden: !isPowerContext }, [
    textField('g-pc-endpoint', 'PowerContext 地址', g.memory.powercontext.endpoint, (value) => {
      g.memory.powercontext = Object.assign({}, g.memory.powercontext, { endpoint: value });
    }, { hint: '本机 PowerContext 服务的根地址，例如 http://127.0.0.1:8000。' }),
    textField('g-pc-token', '访问令牌', g.memory.powercontext.token, (value) => {
      g.memory.powercontext = Object.assign({}, g.memory.powercontext, { token: value });
    }, { secret: true, hint: '服务端没开认证时留空。令牌只存在本机配置里，不进日志。' }),
  ]);
  const optimize = make('div', { hidden: !isPowerContext }, [
    toggleRow('g-pc-optimize', '查询优化', '开启后用模型把这句话改写成检索查询，并带上最近两轮还原指代。默认关闭：指代通常指向刚说过的话，那些轮次本来就在对话历史里。', g.memory.powercontext.optimizeQuery, (value) => {
      g.memory.powercontext = Object.assign({}, g.memory.powercontext, { optimizeQuery: value });
    }),
  ]);
  return card('长期记忆', '对话时用哪个记忆实现；下面的地址、令牌与开关只属于 PowerContext。', [
    selectField('g-memory-provider', '记忆实现', g.memory.provider, memoryProviders.map((item) => ({ value: item.id, label: item.name })), (value) => {
      g.memory.provider = value;
      const show = value === POWERCONTEXT_ID;
      details.hidden = !show;
      optimize.hidden = !show;
    }, '对话时用哪个记忆实现。内置的只带最近若干轮历史；装了第三方记忆插件才会出现更多选项，找不到对应实现时回落内置。'),
    details,
    optimize,
  ]);
}

function pathRows() {
  const meta = state.meta || {};
  const rows = [];
  const pairs = [['用户配置', meta.user], ['内置默认', meta.default], ['动画配置', meta.animations], ['表情包', meta.memes], ['待办数据', meta.todos], ['日志', meta.logs]];
  for (const pair of pairs) {
    if (!pair[1]) continue;
    rows.push(make('div', { class: 'pathRow' }, [
      make('span', { class: 'pathKey', text: pair[0] }),
      make('span', { class: 'pathValue', text: String(pair[1]), title: String(pair[1]) }),
    ]));
  }
  if (Array.isArray(meta.storage)) {
    for (const item of meta.storage) {
      if (!item || !item.path) continue;
      rows.push(make('div', { class: 'pathRow' }, [
        make('span', { class: 'pathKey', text: item.exists === false ? '未生成' : '已存在' }),
        make('span', { class: 'pathValue', text: String(item.path), title: String(item.path) }),
      ]));
    }
  }
  return rows.length ? rows : [make('p', { class: 'empty', text: '读不到落盘位置信息。' })];
}

function formatWorkSource(source) {
  if (source === 'watcher') return 'Codex 日志监听 (watcher)';
  if (source === 'antigravity-watcher') return 'Antigravity 日志监听 (antigravity-watcher)';
  if (source === 'hook') return '外部 Hook 脚本 (hook)';
  return '暂无';
}

function codexBridgeCard() {
  const g = state.globals;
  const watchState = make('p', { class: 'fieldHint', id: 'g-codex-watch-state', text: 'Codex 自动监听：读取中…' });
  const agyWatchState = make('p', { class: 'fieldHint', id: 'g-agy-watch-state', text: 'Antigravity 自动监听：读取中…' });
  const rootsList = make('div', { id: 'g-codex-roots' });
  const lastEvent = make('p', { class: 'fieldHint', id: 'g-codex-last-event', text: '最近联动事件：读取中…' });
  const status = make('span', { class: 'status', id: 'g-codex-status', role: 'status', 'aria-live': 'polite' });

  const renderMeta = (data) => {
    if (!data || typeof data !== 'object') {
      watchState.textContent = 'Codex 自动监听：暂无法读取遥测状态';
      agyWatchState.textContent = 'Antigravity 自动监听：暂无法读取遥测状态';
      lastEvent.textContent = '最近联动事件：暂无（来源：暂无）';
      return;
    }
    const tracked = Number.isFinite(data.trackedFiles) ? data.trackedFiles : 0;
    watchState.textContent =
      (data.codexWatchEnabled ? 'Codex 自动监听：运行中' : 'Codex 自动监听：未启用（仅接收外部 Hook）') +
      '（已追踪 ' +
      tracked +
      ' 个近期会话日志）';
    const agyTracked = Number.isFinite(data.antigravityTrackedFiles) ? data.antigravityTrackedFiles : 0;
    agyWatchState.textContent =
      (data.antigravityWatchEnabled ? 'Antigravity 自动监听：运行中' : 'Antigravity 自动监听：未启用') +
      '（已追踪 ' +
      agyTracked +
      ' 个近期会话日志）';
    rootsList.textContent = '';
    const appendRoots = (prefix, roots) => {
      for (const root of roots) {
        if (!root || !root.path) continue;
        rootsList.appendChild(
          make('div', { class: 'pathRow' }, [
            make('span', { class: 'pathKey', text: prefix + ' ' + (root.exists ? '已就绪' : '待生成') }),
            make('span', { class: 'pathValue', text: String(root.path), title: String(root.path) }),
          ]),
        );
      }
    };
    const roots = Array.isArray(data.watchedRoots) ? data.watchedRoots : [];
    const agyRoots = Array.isArray(data.antigravityWatchedRoots) ? data.antigravityWatchedRoots : [];
    if (roots.length === 0 && agyRoots.length === 0) {
      rootsList.appendChild(make('p', { class: 'empty', text: '未配置 AI 会话监听目录。' }));
    } else {
      appendRoots('Codex', roots);
      appendRoots('AGY', agyRoots);
    }
    const activeNote = data.currentState
      ? ' · 当前状态：' + data.currentState + (data.currentTask ? '（' + data.currentTask + '）' : '')
      : '';
    lastEvent.textContent =
      '最近事件时间：' +
      formatCheckTimestamp(data.lastEventAt) +
      ' · 来源：' +
      formatWorkSource(data.lastEventSource) +
      activeNote;
  };

  const fetchMeta = async (manual) => {
    if (manual) setStatus(status, '正在刷新联动状态…');
    try {
      const response = await fetch('/dsh-pet-7340/work-status/meta', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN },
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        if (manual) setStatus(status, '刷新失败（HTTP ' + response.status + '）', 'error');
        return;
      }
      renderMeta(data);
      if (manual) setStatus(status, '联动状态已更新', 'ok');
    } catch (error) {
      if (manual) setStatus(status, '刷新失败：' + (error && error.message ? error.message : String(error)), 'error');
    }
  };

  const refreshBtn = button('刷新联动状态', async () => {
    refreshBtn.disabled = true;
    try {
      await fetchMeta(true);
    } finally {
      refreshBtn.disabled = false;
    }
  });
  refreshBtn.id = 'g-codex-refresh-btn';

  void fetchMeta(false);

  return card('AI 编程工作状态联动（Codex / Antigravity / 通用 Hook）', '打开上方对应宠物的「工作状态联动」开关后，${BRAND_PET_NAME}会自动陪伴你写代码。', [
    toggleRow('g-antigravity-watch', '启用 Antigravity 自动联动', '自动只读监听本机 ~/.gemini/antigravity/brain 近期会话日志，与 Codex 监听共存、互不冲突。', g.antigravityWatchEnabled, (value) => setGlobal('antigravityWatchEnabled', value)),
    watchState,
    agyWatchState,
    rootsList,
    lastEvent,
    make('div', { class: 'testRow' }, [refreshBtn, status]),
    make('p', {
      class: 'fieldHint',
      text: '1. 内置 Codex / Antigravity 联动（免配置）：自动只读尾随 CODEX_HOME/sessions 与 ~/.gemini/antigravity/brain 近期日志，绝不改动原始配置或读取密钥。',
    }),
    make('p', {
      class: 'fieldHint',
      text: '2. 通用外部 Hook 脚本：其他编程工具、自定义脚本或显式写入（来源标记为 hook）可执行 node scripts/agent-hook.mjs <thinking|working|result|waiting|success|error|clear> [任务说明]。',
    }),
  ]);
}

function formatCheckTimestamp(iso) {
  if (!iso || typeof iso !== 'string') return '尚未检查';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '尚未检查';
  return new Date(ts).toLocaleString();
}

function updateCard() {
  const g = state.globals;
  const lastTime = make('p', { class: 'fieldHint', id: 'g-update-last-time', text: '上次检查时间：读取中…' });
  const status = make('span', { class: 'status', id: 'g-update-status', role: 'status', 'aria-live': 'polite' });
  const link = make('a', {
    id: 'g-update-link',
    class: 'btn ghost',
    text: '前往发布页下载',
    target: '_blank',
    rel: 'noopener noreferrer',
    hidden: true,
  });
  let latestAvailableVersion = '';
  let pollTimer = null;

  const formatSize = (bytes) => {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  };

  const stopPolling = () => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const hotApplyBtn = button('一键热更新', async () => {
    hotApplyBtn.disabled = true;
    hotRestartBtn.hidden = true;
    setStatus(status, '正在启动热更新下载…');
    try {
      const response = await fetch('/standalone-ai/hot-update/apply', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'X-DSH-Pet-Token': TOKEN },
        body: JSON.stringify(latestAvailableVersion ? { version: latestAvailableVersion } : {}),
      });
      const st = await response.json().catch(() => null);
      if (!response.ok || !st) {
        hotApplyBtn.disabled = false;
        setStatus(status, '启动热更新失败（HTTP ' + response.status + '）', 'error');
        return;
      }
      applyHotStatus(st);
      if (
        st.phase === 'checking' ||
        st.phase === 'downloading' ||
        st.phase === 'verifying' ||
        st.phase === 'extracting'
      ) {
        startPolling();
      }
    } catch (error) {
      hotApplyBtn.disabled = false;
      setStatus(status, '热更新失败：' + (error && error.message ? error.message : String(error)), 'error');
    }
  });
  hotApplyBtn.id = 'g-hot-update-btn';
  hotApplyBtn.hidden = true;

  const hotRestartBtn = button('立即重启应用', async () => {
    hotRestartBtn.disabled = true;
    setStatus(status, '正在重启${BRAND_PET_NAME}并切换新版本…');
    try {
      const response = await fetch('/standalone-ai/hot-update/restart', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'X-DSH-Pet-Token': TOKEN },
        body: '{}',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || !data.ok) {
        hotRestartBtn.disabled = false;
        setStatus(status, (data && data.message) || '当前环境无法自动重启，请手动重新打开应用', 'error');
      }
    } catch (error) {
      hotRestartBtn.disabled = false;
      setStatus(status, '重启请求失败：' + (error && error.message ? error.message : String(error)), 'error');
    }
  });
  hotRestartBtn.id = 'g-hot-restart-btn';
  hotRestartBtn.hidden = true;

  const applyHotStatus = (st) => {
    if (!st || typeof st !== 'object') return;
    if (
      st.phase === 'checking' ||
      st.phase === 'downloading' ||
      st.phase === 'verifying' ||
      st.phase === 'extracting'
    ) {
      hotApplyBtn.hidden = true;
      hotRestartBtn.hidden = true;
      const total = Number(st.totalBytes) || 0;
      const done = Number(st.downloadedBytes) || 0;
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      const progress = total > 0 ? '（' + formatSize(done) + ' / ' + formatSize(total) + '，' + pct + '%）' : '';
      setStatus(status, (st.message || '正在处理热更新…') + progress);
      return;
    }
    stopPolling();
    if (st.phase === 'ready' && st.canRestart) {
      hotApplyBtn.hidden = true;
      hotRestartBtn.hidden = false;
      hotRestartBtn.disabled = false;
      setStatus(status, st.message || '热更新已就绪，重启后立即生效', 'ok');
      return;
    }
    if (st.phase === 'error') {
      hotApplyBtn.disabled = false;
      hotRestartBtn.hidden = true;
      link.hidden = false;
      setStatus(status, st.message || '热更新失败，请前往发布页下载完整安装包', 'error');
    }
  };

  const fetchHotStatus = async () => {
    try {
      const response = await fetch('/standalone-ai/hot-update/status', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN },
      });
      if (!response.ok) return null;
      const st = await response.json().catch(() => null);
      if (st) applyHotStatus(st);
      return st;
    } catch {
      return null;
    }
  };

  const startPolling = () => {
    if (pollTimer !== null) return;
    pollTimer = window.setInterval(() => {
      void fetchHotStatus();
    }, 400);
  };

  const applyTelemetry = (data) => {
    lastTime.textContent = '上次检查时间：' + formatCheckTimestamp(data && data.lastCheckedAt);
    if (data && data.releaseUrl) link.setAttribute('href', String(data.releaseUrl));
    if (!data || data.ok === false) {
      hotApplyBtn.hidden = true;
      hotRestartBtn.hidden = true;
      setStatus(status, '上次检查结果：' + ((data && data.message) || '检查更新失败，请稍后重试。'), 'error');
      link.hidden = false;
      return;
    }
    if (!data.lastCheckedAt && !data.latestVersion) {
      hotApplyBtn.hidden = true;
      hotRestartBtn.hidden = true;
      link.hidden = true;
      setStatus(status, '上次检查结果：尚未检查');
      return;
    }
    if (data.hasUpdate) {
      latestAvailableVersion = String(data.latestVersion || '');
      const ignoredNote = data.ignored ? '（已选择忽略此版本提醒）' : '';
      const sizeLabel = formatSize(data.hotUpdateBytes);
      const hotHint =
        data.hotUpdateAvailable === true
          ? '（支持应用内增量热更新' + (sizeLabel ? '，约 ' + sizeLabel : '') + '）'
          : data.hotUpdateReason
            ? '（' + data.hotUpdateReason + '）'
            : '';
      setStatus(
        status,
        '上次检查结果：发现新版本 v' + data.latestVersion + '（当前 v' + data.currentVersion + '）' + hotHint + ignoredNote,
        'ok',
      );
      if (data.hotUpdateAvailable === true) {
        hotApplyBtn.textContent = sizeLabel ? '一键热更新（' + sizeLabel + '）' : '一键热更新';
        hotApplyBtn.hidden = false;
        hotApplyBtn.disabled = false;
      } else {
        hotApplyBtn.hidden = true;
      }
      link.hidden = false;
      return;
    }
    latestAvailableVersion = '';
    hotApplyBtn.hidden = true;
    hotRestartBtn.hidden = true;
    link.hidden = true;
    setStatus(status, '上次检查结果：已是最新版本 v' + data.currentVersion + ' 喵～', 'ok');
  };
  const btn = button('立即检查', async () => {
    btn.disabled = true;
    link.hidden = true;
    hotApplyBtn.hidden = true;
    hotRestartBtn.hidden = true;
    setStatus(status, '正在查询 GitHub Releases…');
    try {
      const response = await fetch('/standalone-ai/check-update?force=1', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN },
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        setStatus(status, '检查更新失败（本机接口返回 HTTP ' + response.status + '）', 'error');
        return;
      }
      applyTelemetry(data);
      await fetchHotStatus();
    } catch (error) {
      setStatus(status, '检查更新失败：' + (error && error.message ? error.message : String(error)), 'error');
    } finally {
      btn.disabled = false;
    }
  });
  btn.id = 'g-update-btn';

  void fetch('/standalone-ai/check-update?cachedOnly=1', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-DSH-Pet-Token': TOKEN },
  })
    .then((response) => (response && response.ok ? response.json().catch(() => null) : null))
    .then((data) => {
      if (data && typeof data.ok === 'boolean') applyTelemetry(data);
      else lastTime.textContent = '上次检查时间：尚未检查';
      return fetchHotStatus();
    })
    .then((st) => {
      if (
        st &&
        (st.phase === 'checking' || st.phase === 'downloading' || st.phase === 'verifying' || st.phase === 'extracting')
      ) {
        startPolling();
      }
    })
    .catch(() => {
      lastTime.textContent = '上次检查时间：尚未检查';
    });

  return card('版本与更新', '自动定时与手动检查 GitHub Releases 新版本；支持应用内验签增量热更新（无需重装全量包）。', [
    toggleRow(
      'g-update-enabled',
      '自动检查更新',
      '启动 15 秒后检查一次，之后按设定间隔静默查询；每个新版本只提醒一次。',
      g.updateCheckEnabled,
      (value) => setGlobal('updateCheckEnabled', value),
    ),
    selectField(
      'g-update-interval',
      '检查间隔',
      String(g.updateCheckIntervalHours || 6),
      [
        { value: '1', label: '每 1 小时' },
        { value: '3', label: '每 3 小时' },
        { value: '6', label: '每 6 小时' },
        { value: '12', label: '每 12 小时' },
        { value: '24', label: '每 24 小时' },
      ],
      (value) => setGlobal('updateCheckIntervalHours', Number(value)),
      '修改自动检查开关或间隔并点页面底部「保存」后立即生效，无需重启。',
    ),
    toggleRow(
      'g-update-mirror-enabled',
      '启用下载加速镜像',
      '仅作用于官方 GitHub Release 热更新清单与增量包下载；镜像校验失败或不可达时自动回退 GitHub 直连。',
      g.updateMirrorEnabled === true,
      (value) => setGlobal('updateMirrorEnabled', value),
    ),
    textField(
      'g-update-mirror-url',
      '下载加速镜像前缀',
      String(g.updateMirrorUrl || ''),
      (value) => setGlobal('updateMirrorUrl', value),
      {
        maxLength: 256,
        placeholder: 'https://example.com/',
        hint: '填写可信的 HTTPS GitHub Releases 加速代理前缀（示例：https://example.com/）；留空则直连 GitHub，点底部「保存」生效。',
      },
    ),
    lastTime,
    make('div', { class: 'testRow' }, [btn, hotApplyBtn, hotRestartBtn, link, status]),
  ]);
}

function advancedCard() {
  return card('高级', '手改配置文件时可以从这里找到位置；「同步」会用内置默认覆盖用户配置。', [
    make('div', {}, pathRows()),
    make('div', { class: 'testRow' }, [button('用内置默认覆盖用户配置', syncFromDefault)]),
  ]);
}

async function syncFromDefault() {
  const confirmed = await confirmDialog({
    title: '用内置默认覆盖用户配置',
    text: '现有的用户配置会被整份替换，这个操作不能撤销。',
    confirmLabel: '覆盖',
    danger: true,
  });
  if (!confirmed) return;
  const status = byId('pet-status');
  setStatus(status, '正在同步…');
  try {
    const merged = await callApi('POST', '/config');
    initDrafts(merged);
    markDirty(false);
    renderPetsPanel();
    setStatus(status, '已用内置默认覆盖用户配置。', 'ok');
  } catch (error) {
    setStatus(status, error && error.message ? error.message : String(error), 'error');
  }
}
`;
}
