/**
 * 全局语音快捷键配置与设置页契约测试：
 * - assets/config.jsonc 默认值、旧配置缺键兼容、GLOBAL_DEFAULT_KEYS 继承
 * - validate / saveUserConfig 对 5 个全局语音快捷键与自动发送字段的校验
 * - 独立设置页 voiceCard() 的文案更新、按键捕获器与草稿/保存体绑定
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { POWERCONTEXT_MEMORY_ID } from '../../shared/memory.ts';
import { DEFAULT_ROAM_CONFIG } from '../../shared/roam.ts';
import { coreScript } from '../../standalone/settings-page/script/core.ts';
import { globalsScript } from '../../standalone/settings-page/script/globals.ts';
import { overlayScript } from '../../standalone/settings-page/script/overlay.ts';
import { petsScript } from '../../standalone/settings-page/script/pets.ts';
import { widgetsScript } from '../../standalone/settings-page/script/widgets.ts';
import { readAllConfig, saveUserConfig, type ConfigPaths } from '../config.ts';
import { GLOBAL_DEFAULT_KEYS, isValidVoiceHotkey } from './constants.ts';
import { topFieldValid } from './validate.ts';

const PETS = [
  {
    id: 'main',
    name: '米饭',
    size: 420,
    balanceEnabled: false,
    whisperEnabled: true,
    workStatusEnabled: true,
    fixedEnabled: false,
    display: 'desktop',
    position: { corner: 'bottom-right', marginX: 36, marginY: 48 },
  },
];

describe('host/config voice-hotkey —— 默认配置、向后兼容、校验与白名单保存', () => {
  test('assets/config.jsonc 内置默认值齐全且进入 GLOBAL_DEFAULT_KEYS', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-voice-hotkey-def-'));
    try {
      const paths: ConfigPaths = {
        defaultFile: fileURLToPath(new URL('../../../assets/config.jsonc', import.meta.url)),
        userFile: join(dir, 'main-config.jsonc'),
        petDir: join(dir, 'pet'),
      };
      const merged = readAllConfig(paths);
      assert.equal(merged.main.voiceHotkeyEnabled, true);
      assert.equal(merged.main.voiceHotkey, 'Alt+Space');
      assert.equal(merged.main.voiceHotkeyMode, 'vad');
      assert.equal(merged.main.voiceSilenceMs, 1200);
      assert.equal(merged.main.voiceAutoSend, true);

      for (const key of [
        'voiceHotkeyEnabled',
        'voiceHotkey',
        'voiceHotkeyMode',
        'voiceSilenceMs',
        'voiceAutoSend',
      ] as const) {
        assert.ok((GLOBAL_DEFAULT_KEYS as readonly string[]).includes(key), `GLOBAL_DEFAULT_KEYS 缺少 ${key}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('向后兼容：旧用户 main-config.jsonc 省略 5 个字段时静默回落默认值，文件宠物继承用户层', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-voice-hotkey-legacy-'));
    try {
      const petDir = join(dir, 'pet');
      mkdirSync(petDir, { recursive: true });
      const paths: ConfigPaths = {
        defaultFile: fileURLToPath(new URL('../../../assets/config.jsonc', import.meta.url)),
        userFile: join(dir, 'main-config.jsonc'),
        petDir,
      };
      writeFileSync(paths.userFile, JSON.stringify({ voiceEnabled: true }), 'utf8');
      writeFileSync(join(petDir, 'extra-config.json'), JSON.stringify({ pets: [{ ...PETS[0], id: 'extra1' }] }));

      const legacyMerged = readAllConfig(paths);
      assert.equal(legacyMerged.main.voiceHotkeyEnabled, true);
      assert.equal(legacyMerged.main.voiceHotkey, 'Alt+Space');
      assert.equal(legacyMerged.main.voiceHotkeyMode, 'vad');
      assert.equal(legacyMerged.main.voiceSilenceMs, 1200);
      assert.equal(legacyMerged.main.voiceAutoSend, true);

      writeFileSync(
        paths.userFile,
        JSON.stringify({
          voiceHotkeyEnabled: false,
          voiceHotkey: 'Ctrl+Shift+V',
          voiceHotkeyMode: 'toggle',
          voiceSilenceMs: 2400,
          voiceAutoSend: false,
        }),
        'utf8',
      );
      const customMerged = readAllConfig(paths);
      assert.equal(customMerged.main.voiceHotkeyEnabled, false);
      assert.equal(customMerged.main.voiceHotkey, 'Ctrl+Shift+V');
      assert.equal(customMerged.main.voiceHotkeyMode, 'toggle');
      assert.equal(customMerged.main.voiceSilenceMs, 2400);
      assert.equal(customMerged.main.voiceAutoSend, false);
      assert.equal(customMerged.extra.voiceHotkey, 'Ctrl+Shift+V');
      assert.equal(customMerged.extra.voiceAutoSend, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('topFieldValid 与 isValidVoiceHotkey 严格校验边界值', () => {
    assert.equal(topFieldValid('voiceHotkeyEnabled', true), true);
    assert.equal(topFieldValid('voiceHotkeyEnabled', false), true);
    assert.equal(topFieldValid('voiceHotkeyEnabled', 'true'), false);

    assert.equal(isValidVoiceHotkey('Alt+Space'), true);
    assert.equal(topFieldValid('voiceHotkey', 'F8'), true);
    assert.equal(topFieldValid('voiceHotkey', 'A'.repeat(64)), true);
    assert.equal(topFieldValid('voiceHotkey', ''), false);
    assert.equal(topFieldValid('voiceHotkey', '   '), false);
    assert.equal(topFieldValid('voiceHotkey', 'A'.repeat(65)), false);
    assert.equal(topFieldValid('voiceHotkey', 'Alt+\nSpace'), false);
    assert.equal(topFieldValid('voiceHotkey', 'Alt+\x00Space'), false);
    assert.equal(topFieldValid('voiceHotkey', 123), false);

    assert.equal(topFieldValid('voiceHotkeyMode', 'vad'), true);
    assert.equal(topFieldValid('voiceHotkeyMode', 'toggle'), true);
    assert.equal(topFieldValid('voiceHotkeyMode', 'hold'), false);

    assert.equal(topFieldValid('voiceSilenceMs', 500), true);
    assert.equal(topFieldValid('voiceSilenceMs', 1200), true);
    assert.equal(topFieldValid('voiceSilenceMs', 4000), true);
    assert.equal(topFieldValid('voiceSilenceMs', 499), false);
    assert.equal(topFieldValid('voiceSilenceMs', 4001), false);
    assert.equal(topFieldValid('voiceSilenceMs', 1200.5), false);
    assert.equal(topFieldValid('voiceSilenceMs', '1200'), false);

    assert.equal(topFieldValid('voiceAutoSend', true), true);
    assert.equal(topFieldValid('voiceAutoSend', false), true);
    assert.equal(topFieldValid('voiceAutoSend', 1), false);
  });

  test('saveUserConfig：合法写入（含 trim）、非法拒绝、省略时透传保留', () => {
    const saved = saveUserConfig({
      pets: PETS,
      voiceHotkeyEnabled: false,
      voiceHotkey: '  Ctrl+Shift+V  ',
      voiceHotkeyMode: 'toggle',
      voiceSilenceMs: 1800,
      voiceAutoSend: false,
    });
    assert.equal(saved?.voiceHotkeyEnabled, false);
    assert.equal(saved?.voiceHotkey, 'Ctrl+Shift+V');
    assert.equal(saved?.voiceHotkeyMode, 'toggle');
    assert.equal(saved?.voiceSilenceMs, 1800);
    assert.equal(saved?.voiceAutoSend, false);

    assert.equal(saveUserConfig({ pets: PETS, voiceHotkey: '' }), null);
    assert.equal(saveUserConfig({ pets: PETS, voiceHotkeyMode: 'invalid' }), null);
    assert.equal(saveUserConfig({ pets: PETS, voiceSilenceMs: 300 }), null);
    assert.equal(saveUserConfig({ pets: PETS, voiceAutoSend: 'yes' }), null);

    const kept = saveUserConfig(
      { pets: PETS },
      {
        pets: PETS,
        voiceHotkeyEnabled: false,
        voiceHotkey: 'F8',
        voiceHotkeyMode: 'toggle',
        voiceSilenceMs: 2000,
        voiceAutoSend: false,
      },
    );
    assert.equal(kept?.voiceHotkeyEnabled, false);
    assert.equal(kept?.voiceHotkey, 'F8');
    assert.equal(kept?.voiceHotkeyMode, 'toggle');
    assert.equal(kept?.voiceSilenceMs, 2000);
    assert.equal(kept?.voiceAutoSend, false);
  });
});

interface FakeNode {
  nodeType: number;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, Array<(e?: unknown) => void>>;
  checked?: boolean;
  value?: string;
  readOnly?: boolean;
  textContent?: string;
  id?: string;
  setAttribute(name: string, value: string): void;
  addEventListener(name: string, fn: (e?: unknown) => void): void;
  append(...kids: FakeNode[]): void;
  blur?: () => void;
  readonly firstElementChild: FakeNode | undefined;
}

function collectText(node: FakeNode): string {
  const own = typeof node.textContent === 'string' ? node.textContent : '';
  const child = (node.children ?? []).map((k) => collectText(k)).join('');
  return own + child;
}

function findIds(node: FakeNode, out: Record<string, FakeNode> = {}): Record<string, FakeNode> {
  if (!node) return out;
  const id = node.id || node.attrs?.id;
  if (id) out[id] = node;
  for (const kid of node.children ?? []) findIds(kid, out);
  return out;
}

function probeVoiceUi() {
  const byId = new Map<string, FakeNode>();
  const makeNode = (): FakeNode => {
    const el: FakeNode = {
      nodeType: 1,
      attrs: {},
      children: [],
      listeners: {},
      value: '',
      checked: false,
      setAttribute(name, value) {
        el.attrs[name] = String(value);
        if (name === 'id') byId.set(String(value), el);
      },
      addEventListener(name, fn) {
        if (!el.listeners[name]) el.listeners[name] = [];
        el.listeners[name].push(fn);
      },
      append(...kids) {
        el.children.push(...kids);
      },
      blur() {},
      get firstElementChild() {
        return el.children.find((kid) => kid && kid.nodeType === 1);
      },
    };
    return el;
  };
  const document = {
    createElement: makeNode,
    createElementNS: makeNode,
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const script = [
    coreScript('/dsh-pet-7340', {
      voices: [{ id: 'edge/zh-CN-XiaoyiNeural', name: '晓伊', tag: '女 · 活泼', provider: 'Edge' }],
      defaultVoice: 'edge/zh-CN-XiaoyiNeural',
      fonts: [],
      displays: [],
      corners: [],
      physics: {},
      font: {},
      weights: { idle: 10, turn: 5, move: 5 },
      roam: DEFAULT_ROAM_CONFIG,
      powerContextProviderId: POWERCONTEXT_MEMORY_ID,
    }),
    widgetsScript(),
    overlayScript(),
    globalsScript(),
    petsScript(),
    'globalThis.__probe = { state, voiceCard, pickGlobals, petsBody };',
  ].join('\n');
  const context: Record<string, unknown> = {
    document,
    navigator: { platform: 'Win32' },
    location: { hash: '', pathname: '/standalone-ai/' },
    history: { replaceState() {} },
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
  };
  runInNewContext(script, context);
  return (
    context as unknown as {
      __probe: {
        state: { globals: Record<string, unknown>; pets: Record<string, unknown[]> };
        voiceCard(): FakeNode;
        pickGlobals(main: Record<string, unknown>): Record<string, unknown>;
        petsBody(): Record<string, unknown>;
      };
    }
  ).__probe;
}

describe('独立模式 语音卡片 UI（独立语音播报与全局语音快捷键控件）', () => {
  test('g-voice 与 g-voice-manual-whisper 分别清晰控制对话与手动碎碎念播报', () => {
    const api = probeVoiceUi();
    api.state.globals = api.pickGlobals({});
    api.state.pets = { main: [] };
    const cardNode = api.voiceCard();
    const text = collectText(cardNode);
    assert.ok(text.includes('对话回复语音播报'));
    assert.ok(text.includes('开启后，每次对话回复都会自动朗读（不影响碎碎念）。'));
    assert.ok(text.includes('手动碎碎念语音播报'));
    assert.ok(text.includes('定时碎碎念语音播报'));
  });

  test('5 个新字段读写、快捷键捕获器与恢复默认按钮同步到草稿和保存体', () => {
    const api = probeVoiceUi();
    const defaults = api.pickGlobals({});
    assert.equal(defaults.voiceHotkeyEnabled, true);
    assert.equal(defaults.voiceHotkey, 'Alt+Space');
    assert.equal(defaults.voiceHotkeyMode, 'vad');
    assert.equal(defaults.voiceSilenceMs, 1200);
    assert.equal(defaults.voiceAutoSend, true);

    api.state.globals = defaults;
    api.state.pets = { main: [] };
    const cardNode = api.voiceCard();
    const nodes = findIds(cardNode);
    for (const id of [
      'g-voice-hotkey-enabled',
      'g-voice-hotkey',
      'g-voice-hotkey-reset',
      'g-voice-hotkey-mode',
      'g-voice-silence-ms',
      'g-voice-auto-send',
    ]) {
      assert.ok(nodes[id], `缺少控件 ${id}`);
    }

    const hotkeyInput = nodes['g-voice-hotkey'];
    const keydown = hotkeyInput.listeners.keydown?.[0];
    assert.ok(keydown, '快捷键输入框应绑定 keydown 捕获器');

    // 纯修饰键或单字母不覆盖当前值
    keydown({ key: 'Control', code: 'ControlLeft', ctrlKey: true, preventDefault() {}, stopPropagation() {} });
    assert.equal(api.state.globals.voiceHotkey, 'Alt+Space');
    keydown({ key: 'a', code: 'KeyA', preventDefault() {}, stopPropagation() {} });
    assert.equal(api.state.globals.voiceHotkey, 'Alt+Space');

    // 捕获 Ctrl+Shift+V 与 F8
    keydown({
      key: 'v',
      code: 'KeyV',
      ctrlKey: true,
      shiftKey: true,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(hotkeyInput.value, 'Ctrl+Shift+V');
    assert.equal(api.petsBody().voiceHotkey, 'Ctrl+Shift+V');

    keydown({ key: 'F8', code: 'F8', preventDefault() {}, stopPropagation() {} });
    assert.equal(hotkeyInput.value, 'F8');
    assert.equal(api.petsBody().voiceHotkey, 'F8');

    // 点击恢复默认 Alt+Space
    nodes['g-voice-hotkey-reset'].listeners.click?.[0]?.();
    assert.equal(hotkeyInput.value, 'Alt+Space');
    assert.equal(api.petsBody().voiceHotkey, 'Alt+Space');

    // 切换其余 4 个字段并校验 petsBody
    nodes['g-voice-hotkey-enabled'].checked = false;
    nodes['g-voice-hotkey-enabled'].listeners.change?.[0]?.();
    nodes['g-voice-silence-ms'].value = '2200';
    nodes['g-voice-silence-ms'].listeners.input?.[0]?.();
    nodes['g-voice-auto-send'].checked = false;
    nodes['g-voice-auto-send'].listeners.change?.[0]?.();

    const body = api.petsBody();
    assert.equal(body.voiceHotkeyEnabled, false);
    assert.equal(body.voiceSilenceMs, 2200);
    assert.equal(body.voiceAutoSend, false);
  });
});
