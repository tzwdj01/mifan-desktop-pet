/**
 * 独立模式设置页「屏幕自由漫游」卡的契约测试。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';

import { POWERCONTEXT_MEMORY_ID } from '../../shared/memory.ts';
import { DEFAULT_ROAM_CONFIG } from '../../shared/roam.ts';
import { coreScript } from './script/core.ts';
import { globalsScript } from './script/globals.ts';
import { overlayScript } from './script/overlay.ts';
import { petsScript } from './script/pets.ts';
import { widgetsScript } from './script/widgets.ts';

interface FakeNode {
  nodeType: number;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, () => void>;
  checked?: boolean;
  value?: string;
  id?: string;
  setAttribute(name: string, value: string): void;
  addEventListener(name: string, fn: () => void): void;
  append(...kids: FakeNode[]): void;
  readonly firstElementChild: FakeNode | undefined;
}

interface Probe {
  state: {
    globals: { roam: { enabled: boolean; mode: string; pace: string; avoidCursor: boolean } };
    pets: Record<string, unknown[]>;
  };
  roamCard(): FakeNode;
  pickGlobals(main: Record<string, unknown>): Probe['state']['globals'];
  petsBody(): { roam: Probe['state']['globals']['roam'] };
}

function probe(): Probe {
  const byId = new Map<string, FakeNode>();
  const node = (): FakeNode => {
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
        el.listeners[name] = fn;
      },
      append(...kids) {
        el.children.push(...kids);
      },
      get firstElementChild() {
        return el.children.find((kid) => kid && kid.nodeType === 1);
      },
    };
    return el;
  };
  const document = {
    createElement: node,
    createElementNS: node,
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const script = [
    coreScript('/dsh-pet-7340', {
      voices: [],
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
    'globalThis.__probe = { state, roamCard, pickGlobals, petsBody };',
  ].join('\n');
  const context: Record<string, unknown> = {
    document,
    location: { hash: '' },
    history: { replaceState() {} },
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
  };
  runInNewContext(script, context);
  return (context as unknown as { __probe: Probe }).__probe;
}

function findIds(node: FakeNode, out: Record<string, FakeNode> = {}): Record<string, FakeNode> {
  if (!node) return out;
  const id = node.id || node.attrs?.id;
  if (id) out[id] = node;
  for (const kid of node.children ?? []) findIds(kid, out);
  return out;
}

describe('独立模式 屏幕自由漫游卡', () => {
  test('读取与回落默认：默认开启 full + normal + 不躲鼠标', () => {
    const api = probe();
    assert.deepEqual({ ...api.pickGlobals({}).roam }, DEFAULT_ROAM_CONFIG);
    assert.deepEqual(
      { ...api.pickGlobals({ roam: { enabled: false, mode: 'edges', pace: 'lively', avoidCursor: true } }).roam },
      { enabled: false, mode: 'edges', pace: 'lively', avoidCursor: true },
    );
  });

  test('四个控件均存在，切开关同步到草稿与保存体', () => {
    const api = probe();
    api.state.globals = api.pickGlobals({});
    api.state.pets = { main: [] };
    const cardNode = api.roamCard();
    const nodes = findIds(cardNode);
    for (const key of ['g-roam-enabled', 'g-roam-mode', 'g-roam-pace', 'g-roam-avoid-cursor']) {
      assert.ok(nodes[key], `缺少控件 ${key}`);
    }
    nodes['g-roam-avoid-cursor'].checked = true;
    nodes['g-roam-avoid-cursor'].listeners.change();
    assert.equal(api.state.globals.roam.avoidCursor, true);
    assert.equal(api.petsBody().roam.avoidCursor, true);

    nodes['g-roam-enabled'].checked = false;
    nodes['g-roam-enabled'].listeners.change();
    assert.equal(api.petsBody().roam.enabled, false);
  });
});
