/**
 * 全动作演示模式（src/shared/showcase.ts）的单元测试。
 *
 * 覆盖队列收集/分组/去重、真实 config.jsonc + 磁盘素材全量覆盖校验、
 * 状态机推进/暂停/步进/异常跳过与展示文案格式化。
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { resolveEntryActionPacks } from '../host/action-packs.ts';
import { readJsonc } from '../host/config/jsonc.ts';
import type { Animations } from './types.ts';
import {
  SHOWCASE_IDLE,
  advanceShowcase,
  collectShowcaseAnimations,
  currentShowcaseItem,
  formatShowcaseDoneText,
  formatShowcaseHeader,
  showcaseProgressPercent,
  startShowcase,
  stepShowcase,
  stopShowcase,
  toggleShowcasePause,
} from './showcase.ts';

const sampleAnimations: Animations = {
  idle: ['idle-a', 'idle-b'],
  turn: ['turn-a', 'idle-a'],
  drag: ['drag-a'],
  clicks: ['click-a', 'click-b'],
  moves: {
    default: { minDist: 40, maxDist: 100 },
    roam: [
      { name: 'walk-roam', speedPxPerSec: 80 },
      { name: 'walk-fast', speedPxPerSec: 160 },
    ],
    actions: [{ name: 'walk-roam' }, { name: 'walk-extra' }],
  },
  categories: [
    { id: '小动作', weight: 10, actions: ['act-1', 'click-a', 'act-2'] },
    { id: '才艺演出', weight: 8, actions: ['talent-1'] },
  ],
  events: {
    balance: ['idle-a', 'bal-1'],
    whisper: ['whisp-1', ['whisp-2', 'act-1']],
    workStatus: ['work-1', ['work-2', 'work-1']],
    customEvent: ['custom-1'],
  },
  sleep: [
    { start: ['sleep-s1'], loop: ['sleep-l1'], end: ['sleep-e1'] },
    { start: ['sleep-s2'], loop: ['sleep-l2'], end: ['sleep-e2'] },
  ],
  baifan: ['bf-1', 'walk-roam'],
};

describe('collectShowcaseAnimations —— 分组顺序与去重', () => {
  test('按逻辑顺序收集并保留首次出现分组的去重结果', () => {
    const items = collectShowcaseAnimations(sampleAnimations);
    assert.deepEqual(items, [
      { name: 'idle-a', group: '待机' },
      { name: 'idle-b', group: '待机' },
      { name: 'turn-a', group: '转向' },
      { name: 'drag-a', group: '拖拽' },
      { name: 'click-a', group: '点击回应' },
      { name: 'click-b', group: '点击回应' },
      { name: 'walk-roam', group: '漫游移动' },
      { name: 'walk-fast', group: '漫游移动' },
      { name: 'walk-extra', group: '漫游移动' },
      { name: 'act-1', group: '小动作' },
      { name: 'act-2', group: '小动作' },
      { name: 'talent-1', group: '才艺演出' },
      { name: 'work-1', group: '工作状态' },
      { name: 'work-2', group: '工作状态' },
      { name: 'whisp-1', group: '碎碎念' },
      { name: 'whisp-2', group: '碎碎念' },
      { name: 'bal-1', group: '余额档位' },
      { name: 'custom-1', group: 'customEvent' },
      { name: 'sleep-s1', group: '睡觉' },
      { name: 'sleep-l1', group: '睡觉' },
      { name: 'sleep-e1', group: '睡觉' },
      { name: 'sleep-s2', group: '睡觉' },
      { name: 'sleep-l2', group: '睡觉' },
      { name: 'sleep-e2', group: '睡觉' },
      { name: 'bf-1', group: '吃白饭' },
    ]);
  });

  test('空输入 / 非法条目安全忽略不崩溃', () => {
    assert.deepEqual(collectShowcaseAnimations(undefined), []);
    assert.deepEqual(collectShowcaseAnimations(null), []);
    assert.deepEqual(
      collectShowcaseAnimations({
        idle: ['', '   ', 'ok-idle'],
        turn: [],
        drag: [],
        clicks: [],
        moves: { default: {}, actions: [] },
        categories: [],
        events: {},
      }),
      [{ name: 'ok-idle', group: '待机' }],
    );
  });

  test('内置 config.jsonc 开启全部动作包后可完整覆盖磁盘所有 webm 素材且零缺失', () => {
    const root = resolve(process.cwd());
    const webmDir = join(root, 'assets', 'webm');
    const diskNames = new Set(
      readdirSync(webmDir)
        .filter((f) => f.endsWith('.webm'))
        .map((f) => f.slice(0, -'.webm'.length)),
    );
    const rawConf = readJsonc(join(root, 'assets', 'config.jsonc')) as Record<string, unknown>;
    const packs = rawConf.actionPacks as Record<string, Record<string, unknown>>;
    const allOnPacks = Object.fromEntries(Object.entries(packs).map(([k, v]) => [k, { ...v, enabled: true }]));
    const resolved = resolveEntryActionPacks(
      { ...rawConf, actionPacks: allOnPacks },
      { hasAsset: (name) => existsSync(join(webmDir, `${name}.webm`)) },
    );
    const items = collectShowcaseAnimations(resolved.animations as unknown as Animations);
    const collectedNames = new Set(items.map((item) => item.name));

    assert.equal(collectedNames.size, items.length, '不应包含重复动作名');
    for (const name of collectedNames) {
      assert.ok(diskNames.has(name), `动作在磁盘缺少对应素材: ${name}`);
    }
    assert.deepEqual([...diskNames].sort(), [...collectedNames].sort(), '应覆盖磁盘全部 webm 素材');
  });
});

describe('showcase 状态机 —— 启停、步进、暂停、完成与异常跳过', () => {
  test('无可用动作时保持 SHOWCASE_IDLE', () => {
    const empty = startShowcase({
      idle: [],
      turn: [],
      drag: [],
      clicks: [],
      moves: { default: {}, actions: [] },
      categories: [],
      events: {},
    });
    assert.deepEqual(empty, SHOWCASE_IDLE);
    assert.equal(currentShowcaseItem(empty), null);
    assert.equal(showcaseProgressPercent(empty), 0);
  });

  test('完整流转：启动 -> 暂停/继续 -> 上/下一支夹取 -> 推进并自然结束', () => {
    let s = startShowcase({
      idle: ['a', 'b'],
      turn: ['c'],
      drag: [],
      clicks: [],
      moves: { default: {}, actions: [] },
      categories: [],
      events: {},
    });
    assert.equal(s.active, true);
    assert.equal(s.index, 0);
    assert.equal(currentShowcaseItem(s)?.name, 'a');
    assert.equal(formatShowcaseHeader(s), '动作演示 1/3 · 待机');
    assert.equal(showcaseProgressPercent(s), 33);

    s = toggleShowcasePause(s);
    assert.equal(s.paused, true);
    assert.equal(formatShowcaseHeader(s), '动作演示 1/3 · 待机（已暂停）');

    // 上一支边界夹取并取消暂停
    s = stepShowcase(s, -1);
    assert.equal(s.index, 0);
    assert.equal(s.paused, false);

    // 下一支 & 越界夹取
    s = stepShowcase(s, 1);
    assert.equal(s.index, 1);
    assert.equal(currentShowcaseItem(s)?.name, 'b');
    s = stepShowcase(s, 1);
    assert.equal(s.index, 2);
    s = stepShowcase(s, 1);
    assert.equal(s.index, 2);

    // 正常完成最后一段（前面再演示一次带 skipped）
    const mid = advanceShowcase({ ...s, index: 1 }, { skipped: true });
    assert.equal(mid.done, false);
    assert.equal(mid.state.index, 2);
    assert.equal(mid.skipped, 1);

    const end = advanceShowcase(mid.state);
    assert.equal(end.done, true);
    assert.equal(end.total, 3);
    assert.equal(end.skipped, 1);
    assert.deepEqual(end.state, SHOWCASE_IDLE);
    assert.equal(formatShowcaseDoneText(3, 0), '全部 3 支动作演示完啦～');
    assert.equal(formatShowcaseDoneText(3, 1), '动作演示完啦（共 3 支，跳过 1 支异常素材）～');

    assert.deepEqual(stopShowcase(), SHOWCASE_IDLE);
  });
});
