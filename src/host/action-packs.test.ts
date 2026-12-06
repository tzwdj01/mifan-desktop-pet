/**
 * `actionPacks`（动作包 / 节日 ±3 天时间窗 / workStatus 专属与回落 / 第 2 套仰睡睡姿）完整单测。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  actionPacksValid,
  DEDICATED_WORK_STATUS_ACTIONS,
  FESTIVAL_PACK_ID,
  isActionPackActive,
  matchFestivalWindow,
  resolveEntryActionPacks,
  SECOND_SLEEP_SET,
} from './action-packs.ts';
import { readAllConfig } from './config.ts';
import { saveUserConfig } from './config/save.ts';

function localDate(y: number, m: number, d: number): Date {
  return new Date(y, m - 1, d, 12, 0, 0);
}

describe('matchFestivalWindow —— 五大节日（春节/中秋/万圣/圣诞/跨年）前后 3 天窗口', () => {
  test('公历固定节日（万圣/圣诞/跨年）±3 天命中，±4 天以外不命中', () => {
    // 万圣夜 10-31
    assert.equal(matchFestivalWindow(localDate(2026, 10, 27)), null);
    assert.equal(matchFestivalWindow(localDate(2026, 10, 28)), '万圣夜');
    assert.equal(matchFestivalWindow(localDate(2026, 10, 31)), '万圣夜');
    assert.equal(matchFestivalWindow(localDate(2026, 11, 3)), '万圣夜');
    assert.equal(matchFestivalWindow(localDate(2026, 11, 4)), null);

    // 圣诞节 12-25
    assert.equal(matchFestivalWindow(localDate(2026, 12, 21)), null);
    assert.equal(matchFestivalWindow(localDate(2026, 12, 22)), '圣诞节');
    assert.equal(matchFestivalWindow(localDate(2026, 12, 25)), '圣诞节');
    assert.equal(matchFestivalWindow(localDate(2026, 12, 27)), '圣诞节');

    // 跨年 12-31 ~ 01-01 跨年边界（12-28 亦在圣诞 +3 天交界窗内，12-29 起专命中跨年夜）
    assert.ok(matchFestivalWindow(localDate(2026, 12, 28)) !== null);
    assert.equal(matchFestivalWindow(localDate(2026, 12, 29)), '跨年夜');
    assert.equal(matchFestivalWindow(localDate(2026, 12, 31)), '跨年夜');
    assert.equal(matchFestivalWindow(localDate(2027, 1, 1)), '元旦');
    assert.equal(matchFestivalWindow(localDate(2027, 1, 3)), '元旦');
    assert.equal(matchFestivalWindow(localDate(2027, 1, 5)), null);
  });

  test('农历节日（2026 春节 2-17 / 2026 中秋 9-25）±3 天命中', () => {
    // 2026 年正月初一为 2026-02-17
    assert.equal(matchFestivalWindow(localDate(2026, 2, 13)), null);
    assert.equal(matchFestivalWindow(localDate(2026, 2, 14)), '春节');
    assert.equal(matchFestivalWindow(localDate(2026, 2, 17)), '春节');
    assert.equal(matchFestivalWindow(localDate(2026, 2, 20)), '春节');
    assert.equal(matchFestivalWindow(localDate(2026, 2, 21)), null);

    // 2026 年八月十五中秋节为 2026-09-25
    assert.equal(matchFestivalWindow(localDate(2026, 9, 21)), null);
    assert.equal(matchFestivalWindow(localDate(2026, 9, 22)), '中秋节');
    assert.equal(matchFestivalWindow(localDate(2026, 9, 25)), '中秋节');
    assert.equal(matchFestivalWindow(localDate(2026, 9, 28)), '中秋节');
    assert.equal(matchFestivalWindow(localDate(2026, 9, 29)), null);
  });
});

describe('isActionPackActive —— 节日 ±3 天与二十四节气 ±1 天联动', () => {
  test('auto 模式下在二十四节气 ±1 天自动激活，主要节日重叠时以节日名优先', () => {
    // 2026 立春 2-04、谷雨 4-20、冬至 12-22
    assert.deepEqual(isActionPackActive(FESTIVAL_PACK_ID, 'auto', localDate(2026, 2, 4)), {
      active: true,
      matchedHoliday: '立春',
    });
    assert.deepEqual(isActionPackActive(FESTIVAL_PACK_ID, 'auto', localDate(2026, 2, 3)), {
      active: true,
      matchedHoliday: '立春',
    });
    assert.deepEqual(isActionPackActive(FESTIVAL_PACK_ID, 'auto', localDate(2026, 4, 20)), {
      active: true,
      matchedHoliday: '谷雨',
    });
    assert.deepEqual(isActionPackActive(FESTIVAL_PACK_ID, 'auto', localDate(2026, 12, 21)), {
      active: true,
      matchedHoliday: '冬至',
    });

    // 2026-02-18 既是雨水当天，又落在 2-17 春节 ±3 天内 → 春节优先
    assert.deepEqual(isActionPackActive(FESTIVAL_PACK_ID, 'auto', localDate(2026, 2, 18)), {
      active: true,
      matchedHoliday: '春节',
    });

    // 2026-11-28（小雪 11-22 过后 6 天、大雪 12-07 前 9 天）→ 不命中
    assert.deepEqual(isActionPackActive(FESTIVAL_PACK_ID, 'auto', localDate(2026, 11, 28)), {
      active: false,
      matchedHoliday: null,
    });
  });
});

describe('resolveEntryActionPacks —— 动作包素材过滤、workStatus 专属升级与仰睡条件拼接', () => {
  const baseEntry = {
    animations: {
      idle: ['待机呼吸'],
      turn: ['东张西望转向'],
      drag: ['悬空挣扎'],
      clicks: ['点击-蹭蹭开心'],
      moves: { default: { minDist: 45, maxDist: 150 }, actions: [] },
      categories: [{ id: '小动作', weight: 28, actions: ['打哈欠伸懒腰'] }],
      events: {
        balance: ['待机呼吸'],
        whisper: ['碎碎念-歪头喵喵'],
        workStatus: ['东张西望转向', '踩键盘捣乱', '舔毛洗脸', '揣手手发呆', '点击-蹭蹭开心', '点击-吓一跳炸毛'],
      },
      sleep: [{ start: ['睡觉-开始'], loop: ['睡觉-循环'], end: ['睡觉-起来'] }],
    },
    actionPacks: {
      seasons: { label: '四季', weight: 14, enabled: true, actions: ['四季-春天扑蝴蝶', '四季-夏天吹风扇摊平'] },
      mood: { label: '情绪', weight: 14, enabled: false, actions: ['情绪-委屈撇嘴'] },
      festival: { label: '时节', weight: 16, enabled: 'auto', actions: ['节日-圣诞红帽'] },
    },
  };

  test('缺素材时平滑忽略不注入，就绪动作自动进入 categories 与 whisper', () => {
    const readySet = new Set(['四季-春天扑蝴蝶', '情绪-委屈撇嘴', '节日-圣诞红帽']);
    const offHoliday = resolveEntryActionPacks(baseEntry, {
      hasAsset: (n) => readySet.has(n),
      now: localDate(2026, 11, 28),
    });
    const cats = offHoliday.animations.categories as Array<{ id: string; actions: string[] }>;
    assert.equal(cats.length, 2, '仅有启用的 seasons 就绪动作加入分类');
    assert.deepEqual(cats[1], { id: '四季', weight: 14, actions: ['四季-春天扑蝴蝶'] });
    const whisper = (offHoliday.animations.events as Record<string, string[]>).whisper;
    assert.deepEqual(whisper, ['碎碎念-歪头喵喵', '四季-春天扑蝴蝶']);

    // 圣诞节当天自动启用时节包
    const onHoliday = resolveEntryActionPacks(baseEntry, {
      hasAsset: (n) => readySet.has(n),
      now: localDate(2026, 12, 25),
    });
    const holidayCats = onHoliday.animations.categories as Array<{ id: string; actions: string[] }>;
    assert.equal(holidayCats.length, 3);
    assert.deepEqual(holidayCats[2], { id: '时节', weight: 16, actions: ['节日-圣诞红帽'] });
  });

  test('workStatus 仅替换已就绪的专属动作并保留其余回落；仰睡三段齐全才追加第 2 套', () => {
    const partial = new Set<string>([
      DEDICATED_WORK_STATUS_ACTIONS[0],
      DEDICATED_WORK_STATUS_ACTIONS[1],
      SECOND_SLEEP_SET.start[0],
    ]);
    const resPartial = resolveEntryActionPacks(baseEntry, {
      hasAsset: (n) => partial.has(n),
      now: localDate(2026, 11, 28),
    });
    const wsPartial = (resPartial.animations.events as Record<string, string[]>).workStatus;
    assert.deepEqual(wsPartial, [
      DEDICATED_WORK_STATUS_ACTIONS[0],
      DEDICATED_WORK_STATUS_ACTIONS[1],
      '舔毛洗脸',
      '揣手手发呆',
      '点击-蹭蹭开心',
      '点击-吓一跳炸毛',
    ]);
    assert.equal((resPartial.animations.sleep as unknown[]).length, 1, '仰睡三段未齐不得追加');

    const fullSleepAndWork = new Set<string>([
      ...DEDICATED_WORK_STATUS_ACTIONS,
      SECOND_SLEEP_SET.start[0],
      SECOND_SLEEP_SET.loop[0],
      SECOND_SLEEP_SET.end[0],
    ]);
    const resFull = resolveEntryActionPacks(baseEntry, {
      hasAsset: (n) => fullSleepAndWork.has(n),
      now: localDate(2026, 11, 28),
    });
    const wsFull = (resFull.animations.events as Record<string, string[]>).workStatus;
    assert.deepEqual(wsFull, [...DEDICATED_WORK_STATUS_ACTIONS]);
    assert.equal((resFull.animations.sleep as unknown[]).length, 2, '仰睡三段齐全自动追加第 2 套睡姿');
  });
});

describe('actionPacks 校验、保存与 readAllConfig 集成', () => {
  test('actionPacksValid 与 saveUserConfig 拒绝非法值并完整保留合法配置', () => {
    const valid = {
      seasons: { label: '四季', weight: 14, enabled: true, actions: ['四季-春天扑蝴蝶'] },
      festival: { label: '时节', weight: 16, enabled: 'auto', actions: ['节日-圣诞红帽'] },
    };
    assert.equal(actionPacksValid(valid), true);
    assert.equal(actionPacksValid({ bad: { label: '', weight: 1, enabled: true, actions: ['a'] } }), false);
    assert.equal(actionPacksValid({ bad: { label: 'x', weight: -1, enabled: true, actions: ['a'] } }), false);
    assert.equal(actionPacksValid({ bad: { label: 'x', weight: 1, enabled: 'maybe', actions: ['a'] } }), false);

    const pets = [
      {
        id: 'main',
        name: '米饭',
        size: 420,
        balanceEnabled: false,
        display: 'desktop',
        position: { corner: 'bottom-right', marginX: 36, marginY: 48 },
      },
    ];
    assert.equal(saveUserConfig({ pets, actionPacks: { bad: {} } }, undefined), null);
    const saved = saveUserConfig({ pets, actionPacks: valid }, undefined) as Record<string, unknown>;
    assert.deepEqual(saved.actionPacks, valid);
  });

  test('readAllConfig 自动探测包内与用户目录素材并应用 actionPacks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mifan-ap-cfg-'));
    try {
      const assetsDir = join(dir, 'assets');
      const webmDir = join(assetsDir, 'webm');
      const userDir = join(dir, 'user');
      mkdirSync(webmDir, { recursive: true });
      mkdirSync(userDir, { recursive: true });
      writeFileSync(join(webmDir, '四季-春天扑蝴蝶.webm'), 'stub', 'utf8');
      writeFileSync(join(webmDir, '工作-狂敲键盘.webm'), 'stub', 'utf8');

      const defaultFile = join(assetsDir, 'config.jsonc');
      const userFile = join(userDir, 'main-config.jsonc');
      writeFileSync(
        defaultFile,
        JSON.stringify({
          whisperPrompt: 'test',
          sleepRefuseTexts: ['a'],
          chatMemoryRounds: 4,
          whisperImageEnabled: false,
          chatImageEnabled: false,
          chatAnimationEnabled: false,
          notificationsEnabled: false,
          confineToScreen: true,
          pets: [
            {
              id: 'main',
              name: '米饭',
              size: 420,
              balanceEnabled: false,
              display: 'desktop',
              position: { corner: 'bottom-right', marginX: 36, marginY: 48 },
            },
          ],
          animations: {
            idle: ['待机呼吸'],
            turn: ['东张西望转向'],
            drag: ['悬空挣扎'],
            clicks: ['点击-蹭蹭开心'],
            moves: {
              default: { minDist: 45, maxDist: 150 },
              actions: [],
              roam: [
                { name: '四季-春天扑蝴蝶', speedPxPerSec: 120 },
                { name: '不存在的漫游动画', speedPxPerSec: 130 },
              ],
            },
            categories: [{ id: '小动作', weight: 28, actions: ['打哈欠伸懒腰'] }],
            events: {
              balance: ['待机呼吸'],
              whisper: ['碎碎念-歪头喵喵'],
              workStatus: ['东张西望转向', '踩键盘捣乱', '舔毛洗脸', '揣手手发呆', '点击-蹭蹭开心', '点击-吓一跳炸毛'],
            },
          },
          actionPacks: {
            seasons: { label: '四季', weight: 14, enabled: true, actions: ['四季-春天扑蝴蝶', '四季-冬天钻被窝'] },
          },
          eventsRefreshSec: { balance: 1800, whisper: 300 },
          physics: {
            gravity: 1650,
            restitution: 0.58,
            groundFriction: 3.8,
            ceilingBounce: true,
            petCollision: true,
            throwPower: 0.85,
          },
          font: { family: 'candy', size: 21, followPet: true },
          whisperModel: { provider: '', model: '' },
          chatModel: { provider: '', model: '' },
          animationWeights: { idle: 15, turn: 6, move: 7 },
        }),
        'utf8',
      );

      const merged = readAllConfig({ defaultFile, userFile, petDir: join(userDir, 'pet') });
      const anims = merged.main.animations as Record<string, unknown>;
      const cats = anims.categories as Array<{ id: string; actions: string[] }>;
      assert.deepEqual(cats[1], { id: '四季', weight: 14, actions: ['四季-春天扑蝴蝶'] });
      const ws = (anims.events as Record<string, string[]>).workStatus;
      assert.equal(ws[0], '东张西望转向');
      assert.equal(ws[1], '工作-狂敲键盘');
      const roamPool = ((anims.moves as Record<string, unknown>).roam as Array<{ name: string }>) ?? [];
      assert.deepEqual(roamPool, [{ name: '四季-春天扑蝴蝶', speedPxPerSec: 120 }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
