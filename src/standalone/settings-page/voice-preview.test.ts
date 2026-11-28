/**
 * 独立模式设置页「试听当前音色」控件的契约测试。
 * 验证点击后带令牌调用 `/dsh-pet-7340/voice/speak` 并携带当前选中音色。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { POWERCONTEXT_MEMORY_ID } from '../../shared/memory.ts';
import { coreScript } from './script/core.ts';
import { globalsScript } from './script/globals.ts';
import { widgetsScript } from './script/widgets.ts';

interface FakeNode {
  nodeType: number;
  attrs: Record<string, string>;
  dataset: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, () => Promise<void> | void>;
  disabled?: boolean;
  textContent?: string;
  setAttribute(name: string, value: string): void;
  addEventListener(name: string, fn: () => Promise<void> | void): void;
  append(...kids: FakeNode[]): void;
}

interface FetchRecord {
  readonly url: string;
  readonly init: RequestInit;
}

function createVoiceProbe() {
  const byId = new Map<string, FakeNode>();
  const requests: FetchRecord[] = [];
  const node = (): FakeNode => {
    const el: FakeNode = {
      nodeType: 1,
      attrs: {},
      dataset: {},
      children: [],
      listeners: {},
      disabled: false,
      textContent: '',
      setAttribute(name, value) {
        el.attrs[name] = String(value);
        if (name === 'id') byId.set(String(value), el);
      },
      addEventListener(name, fn) {
        el.listeners[name] = fn;
      },
      append(...kids) {
        el.children.push(...kids);
      },
    };
    return el;
  };
  const document = {
    createElement: node,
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
      powerContextProviderId: POWERCONTEXT_MEMORY_ID,
    }),
    widgetsScript(),
    globalsScript(),
    'globalThis.__probe = { state, voicePreviewRow };',
  ].join('\n');

  const context: Record<string, unknown> = {
    document,
    location: { hash: '#token=voice-test-token', pathname: '/standalone-ai/' },
    history: { replaceState() {} },
    URLSearchParams,
    fetch: async (url: string, init: RequestInit = {}) => {
      requests.push({ url, init });
      return {
        ok: true,
        status: 200,
        blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }),
      };
    },
  };
  runInNewContext(script, context);
  const api = context.__probe as {
    state: { globals: { voiceName: string; voiceVolume: number } };
    voicePreviewRow(): FakeNode;
  };
  api.state.globals = { voiceName: 'edge/zh-CN-XiaoyiNeural', voiceVolume: 0.8 };
  return { api, byId, requests };
}

describe('独立模式 语音试听按钮', () => {
  test('点击试听：带令牌向 /voice/speak 发起合成请求并安全回退无 Audio 环境', async () => {
    const { api, byId, requests } = createVoiceProbe();
    api.voicePreviewRow();
    const btn = byId.get('g-voice-preview');
    const result = byId.get('g-voice-preview-result');
    assert.ok(btn && result);

    await btn.listeners.click?.();
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, '/dsh-pet-7340/voice/speak');
    assert.equal((requests[0]?.init.headers as Record<string, string>)['X-DSH-Pet-Token'], 'voice-test-token');
    const sent = JSON.parse(String(requests[0]?.init.body ?? '{}')) as { text: string; voice: string };
    assert.equal(sent.voice, 'edge/zh-CN-XiaoyiNeural');
    assert.ok(sent.text.length > 0);
    assert.equal(btn.disabled, false);
    assert.equal(result.dataset.ok, 'true');
  });
});
