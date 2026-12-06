/**
 * 桌面端全局语音输入快捷键：主进程注册/换绑/Esc 生命周期 + 渲染端无焦点单次录音与发送。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const { createGlobalVoiceHotkey } = require('../../runtime/electron-helper/main/global-voice-hotkey.js');

function makeGlobalShortcutHarness({ conflictKeys = new Set(), throwKeys = new Set() } = {}) {
  const registered = new Map();
  const events = [];
  const globalShortcut = {
    register(acc, cb) {
      events.push({ op: 'register', acc });
      if (throwKeys.has(acc)) throw new Error('invalid accelerator');
      if (conflictKeys.has(acc) || registered.has(acc)) return false;
      registered.set(acc, cb);
      return true;
    },
    unregister(acc) {
      events.push({ op: 'unregister', acc });
      registered.delete(acc);
    },
  };
  return {
    globalShortcut,
    registered,
    events,
    press(acc) {
      const cb = registered.get(acc);
      if (!cb) throw new Error(`accelerator not registered: ${acc}`);
      cb();
    },
  };
}

describe('Electron 主进程 createGlobalVoiceHotkey', () => {
  test('sync 注册与无冲突重绑：先注销旧快捷键，不抢窗口焦点', () => {
    const gs = makeGlobalShortcutHarness();
    const sent = [];
    let focusCalls = 0;
    let showCalls = 0;
    const win = {
      isDestroyed: () => false,
      focus: () => {
        focusCalls += 1;
      },
      show: () => {
        showCalls += 1;
      },
      webContents: {
        send: (channel, payload) => sent.push({ channel, payload }),
      },
    };

    const manager = createGlobalVoiceHotkey({ globalShortcut: gs.globalShortcut, getTargetWindow: () => win });
    const r1 = manager.sync({ enabled: true, accelerator: 'Alt+Space' });
    assert.deepEqual(r1, { ok: true, conflict: false, accelerator: 'Alt+Space' });
    assert.equal(gs.registered.has('Alt+Space'), true);

    gs.press('Alt+Space');
    assert.deepEqual(sent, [{ channel: 'pet:global-voice-trigger', payload: { action: 'toggle' } }]);
    assert.equal(focusCalls, 0);
    assert.equal(showCalls, 0);

    // 重绑新快捷键：先 unregister 旧键再 register 新键
    const r2 = manager.sync({ enabled: true, accelerator: 'Ctrl+Shift+V' });
    assert.deepEqual(r2, { ok: true, conflict: false, accelerator: 'Ctrl+Shift+V' });
    assert.equal(gs.registered.has('Alt+Space'), false);
    assert.equal(gs.registered.has('Ctrl+Shift+V'), true);
    const unregIdx = gs.events.findIndex((e) => e.op === 'unregister' && e.acc === 'Alt+Space');
    const regIdx = gs.events.findIndex((e) => e.op === 'register' && e.acc === 'Ctrl+Shift+V');
    assert.ok(unregIdx !== -1 && regIdx > unregIdx, '重绑时必须先注销旧键再注册新键');

    // 禁用时注销并不注册新键
    const r3 = manager.sync({ enabled: false, accelerator: 'Ctrl+Shift+V' });
    assert.deepEqual(r3, { ok: true, conflict: false, accelerator: '' });
    assert.equal(gs.registered.size, 0);
  });

  test('冲突检测：注册失败时发送 pet:voice-hotkey-conflict 并返回 conflict=true', () => {
    const gs = makeGlobalShortcutHarness({ conflictKeys: new Set(['Alt+Space']) });
    const sent = [];
    const win = {
      isDestroyed: () => false,
      webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    };
    const manager = createGlobalVoiceHotkey({ globalShortcut: gs.globalShortcut, getTargetWindow: () => win });

    const res = manager.sync({ enabled: true, accelerator: 'Alt+Space' });
    assert.deepEqual(res, { ok: false, conflict: true, accelerator: 'Alt+Space' });
    assert.deepEqual(sent, [{ channel: 'pet:voice-hotkey-conflict', payload: { accelerator: 'Alt+Space' } }]);
  });

  test('Esc 仅在录音中临时注册，按 Esc 取消或结束录音后立即注销，quit 时全部清理', () => {
    const gs = makeGlobalShortcutHarness();
    const sent = [];
    const win = {
      isDestroyed: () => false,
      webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    };
    const manager = createGlobalVoiceHotkey({ globalShortcut: gs.globalShortcut, getTargetWindow: () => win });
    manager.sync({ enabled: true, accelerator: 'F8' });

    assert.equal(gs.registered.has('Escape'), false, '非录音态绝不劫持全局 Escape');

    manager.setRecording(true);
    assert.equal(gs.registered.has('Escape'), true);

    gs.press('Escape');
    assert.equal(gs.registered.has('Escape'), false, '触发 Esc 取消后立即释放 Escape');
    assert.deepEqual(sent, [{ channel: 'pet:global-voice-trigger', payload: { action: 'cancel' } }]);

    // 再次进入录音并由正常结束调用 setRecording(false)
    manager.setRecording(true);
    assert.equal(gs.registered.has('Escape'), true);
    manager.setRecording(false);
    assert.equal(gs.registered.has('Escape'), false);

    // unregisterAll 清理所有快捷键
    manager.setRecording(true);
    manager.unregisterAll();
    assert.equal(gs.registered.size, 0);
  });
});

describe('桌面渲染端 sprite/voice-hotkey.js 无焦点单次录音与发送', () => {
  function setupSpriteVoice({
    hearOutcome = { ok: true, text: '你好米饭' },
    clip = { wave: new Uint8Array([1, 2, 3]), peak: 0.2 },
    elapsedMs = 900,
    sendChatResult = { ok: true },
  } = {}) {
    class Sprite {}
    const bubbles = [];
    const chatCalls = [];
    const hearCalls = [];
    const recordingFlags = [];
    let currentRecordOpts = null;
    let cancelled = 0;
    let stopped = 0;
    let chatOpened = 0;

    const context = {
      PetSprite: Sprite,
      BASE: 'http://127.0.0.1:3080/dsh-pet-7340',
      S: {
        MAX_RECORD_MS: 200000,
        MIN_RECORD_MS: 300,
        SILENCE_PEAK: 0.002,
        DEFAULT_VAD_NO_SPEECH_MS: 6000,
        DEFAULT_VAD_SPEECH_THRESHOLD: 0.012,
        canRecord: () => true,
        toBase64: () => 'BASE64_WAV',
        async startRecording(opts) {
          currentRecordOpts = opts;
          return {
            elapsedMs: () => elapsedMs,
            async stop() {
              stopped += 1;
              return clip;
            },
            cancel() {
              cancelled += 1;
            },
          };
        },
        async hearAudio(url, audio) {
          hearCalls.push({ url, audio });
          return hearOutcome;
        },
        async sendChat(url, text) {
          chatCalls.push({ url, text });
          return sendChatResult;
        },
      },
      window: {
        petBridge: {
          ensureMicPermission: async () => ({ granted: true }),
          setVoiceHotkeyRecording: (active) => recordingFlags.push(active),
        },
      },
      setTimeout,
      clearTimeout,
    };

    vm.runInNewContext(
      readFileSync(new URL('../../runtime/electron-helper/sprite/voice-hotkey.js', import.meta.url), 'utf8'),
      context,
    );

    const sprite = new Sprite();
    sprite.pet = { id: 'main' };
    sprite.showChatFromMenu = () => {
      chatOpened += 1;
    };
    sprite.showWhisper = (text, _img, _url, duration, anim) => {
      bubbles.push({ text, duration, anim });
    };

    return {
      sprite,
      bubbles,
      chatCalls,
      hearCalls,
      recordingFlags,
      getRecordOpts: () => currentRecordOpts,
      getStats: () => ({ cancelled, stopped, chatOpened }),
    };
  }

  test('VAD 停顿自动发：不开对话窗，先显示状态气泡，识别后发 /chat?pet=main&surface=desktop', async () => {
    const h = setupSpriteVoice({ hearOutcome: { ok: true, text: '  帮我查下天气  ' } });
    h.sprite.handleGlobalVoiceTrigger({ action: 'toggle' }, { voiceHotkeyMode: 'vad', voiceSilenceMs: 1400 });

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.getStats().chatOpened, 0, '绝不能打开对话弹窗');
    assert.deepEqual(h.recordingFlags, [true]);
    assert.equal(h.getRecordOpts()?.silenceStopMs, 1400);
    assert.ok(h.bubbles[0].text.includes('正在听你说'));

    // 模拟 VAD 检测到停顿
    h.getRecordOpts().onAutoStop('silence');
    await new Promise((r) => setTimeout(r, 10));

    assert.deepEqual(h.recordingFlags, [true, false]);
    assert.equal(h.hearCalls.length, 1);
    assert.equal(h.hearCalls[0].url, 'http://127.0.0.1:3080/dsh-pet-7340/voice/hear');
    assert.equal(h.chatCalls.length, 1);
    assert.equal(h.chatCalls[0].url, 'http://127.0.0.1:3080/dsh-pet-7340/chat?pet=main&surface=desktop');
    assert.equal(h.chatCalls[0].text, '帮我查下天气');
    assert.ok(h.bubbles.some((b) => b.text === '📝 「帮我查下天气」'));
  });

  test('no-speech / 静音 / 识别空文本 / Esc 取消绝不发 /chat', async () => {
    // 1. no-speech
    const h1 = setupSpriteVoice();
    h1.sprite.handleGlobalVoiceTrigger({ action: 'toggle' }, { voiceHotkeyMode: 'vad', voiceSilenceMs: 1200 });
    await new Promise((r) => setTimeout(r, 10));
    h1.getRecordOpts().onAutoStop('no-speech');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(h1.hearCalls.length, 0);
    assert.equal(h1.chatCalls.length, 0);
    assert.equal(h1.getStats().cancelled, 1);

    // 2. peak < SILENCE_PEAK
    const h2 = setupSpriteVoice({ clip: { wave: new Uint8Array([0]), peak: 0.0005 } });
    h2.sprite.handleGlobalVoiceTrigger({ action: 'toggle' }, { voiceHotkeyMode: 'toggle' });
    await new Promise((r) => setTimeout(r, 10));
    h2.sprite.handleGlobalVoiceTrigger({ action: 'toggle' }, { voiceHotkeyMode: 'toggle' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(h2.hearCalls.length, 0);
    assert.equal(h2.chatCalls.length, 0);

    // 3. /voice/hear 返回空文本
    const h3 = setupSpriteVoice({ hearOutcome: { ok: true, text: '   ' } });
    h3.sprite.handleGlobalVoiceTrigger({ action: 'toggle' }, { voiceHotkeyMode: 'toggle' });
    await new Promise((r) => setTimeout(r, 10));
    h3.sprite.handleGlobalVoiceTrigger({ action: 'toggle' }, { voiceHotkeyMode: 'toggle' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(h3.hearCalls.length, 1);
    assert.equal(h3.chatCalls.length, 0);

    // 4. Esc 取消
    const h4 = setupSpriteVoice();
    h4.sprite.handleGlobalVoiceTrigger({ action: 'toggle' }, { voiceHotkeyMode: 'vad', voiceSilenceMs: 1200 });
    await new Promise((r) => setTimeout(r, 10));
    h4.sprite.handleGlobalVoiceTrigger({ action: 'cancel' }, { voiceHotkeyMode: 'vad' });
    assert.equal(h4.getStats().cancelled, 1);
    assert.equal(h4.chatCalls.length, 0);
    assert.equal(h4.bubbles[h4.bubbles.length - 1].text, '已取消语音输入');
  });
});
