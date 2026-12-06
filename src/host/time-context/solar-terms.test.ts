/**
 * 农历二十四节气（src/host/time-context/solar-terms.ts）单元测试。
 *
 * 对照 2026 年全年 24 节气紫金山天文台历表、2025/2027 跨年边界、以及 ±1 天触发窗与非法 Date 兜底。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  matchSolarTermWindow,
  SOLAR_TERM_NAMES,
  SOLAR_TERM_WINDOW_DAYS,
  solarTermAt,
  solarTermsOfYear,
} from './solar-terms.ts';

function localDate(y: number, m: number, d: number): Date {
  return new Date(y, m - 1, d, 12, 0, 0);
}

describe('solarTermsOfYear / solarTermAt —— 天文二十四节气历表校验', () => {
  test('2026 年全部 24 节气北京时间公历月日与紫金山天文历表逐一吻合', () => {
    assert.equal(SOLAR_TERM_NAMES.length, 24);
    assert.equal(SOLAR_TERM_WINDOW_DAYS, 1);

    const expected2026 = [
      { name: '小寒', month: 1, day: 5 },
      { name: '大寒', month: 1, day: 20 },
      { name: '立春', month: 2, day: 4 },
      { name: '雨水', month: 2, day: 18 },
      { name: '惊蛰', month: 3, day: 5 },
      { name: '春分', month: 3, day: 20 },
      { name: '清明', month: 4, day: 5 },
      { name: '谷雨', month: 4, day: 20 },
      { name: '立夏', month: 5, day: 5 },
      { name: '小满', month: 5, day: 21 },
      { name: '芒种', month: 6, day: 5 },
      { name: '夏至', month: 6, day: 21 },
      { name: '小暑', month: 7, day: 7 },
      { name: '大暑', month: 7, day: 23 },
      { name: '立秋', month: 8, day: 7 },
      { name: '处暑', month: 8, day: 23 },
      { name: '白露', month: 9, day: 7 },
      { name: '秋分', month: 9, day: 23 },
      { name: '寒露', month: 10, day: 8 },
      { name: '霜降', month: 10, day: 23 },
      { name: '立冬', month: 11, day: 7 },
      { name: '小雪', month: 11, day: 22 },
      { name: '大雪', month: 12, day: 7 },
      { name: '冬至', month: 12, day: 22 },
    ] as const;

    assert.deepEqual(solarTermsOfYear(2026), expected2026);
    for (const item of expected2026) {
      assert.equal(solarTermAt(localDate(2026, item.month, item.day)), item.name);
    }
    assert.equal(solarTermAt(localDate(2026, 11, 28)), null);
  });

  test('2025 / 2027 关键交节偏移与跨世纪年份准确', () => {
    assert.equal(solarTermAt(localDate(2025, 2, 3)), '立春');
    assert.equal(solarTermAt(localDate(2025, 4, 4)), '清明');
    assert.equal(solarTermAt(localDate(2025, 12, 21)), '冬至');

    assert.equal(solarTermAt(localDate(2027, 2, 4)), '立春');
    assert.equal(solarTermAt(localDate(2027, 12, 22)), '冬至');
  });

  test('非法 Date 返回 null', () => {
    assert.equal(solarTermAt(new Date('invalid')), null);
  });
});

describe('matchSolarTermWindow —— ±1 天窗口与边界检测', () => {
  test('节气当天及前后 1 天命中，前后 2 天起不命中', () => {
    // 2026 谷雨为 4-20
    assert.equal(matchSolarTermWindow(localDate(2026, 4, 18)), null);
    assert.equal(matchSolarTermWindow(localDate(2026, 4, 19)), '谷雨');
    assert.equal(matchSolarTermWindow(localDate(2026, 4, 20)), '谷雨');
    assert.equal(matchSolarTermWindow(localDate(2026, 4, 21)), '谷雨');
    assert.equal(matchSolarTermWindow(localDate(2026, 4, 22)), null);
  });

  test('跨年探测与非法输入安全处理', () => {
    // 2026-01-04 为小寒 (2026-01-05) 前 1 天；2025-12-20 为冬至 (2025-12-21) 前 1 天
    assert.equal(matchSolarTermWindow(localDate(2026, 1, 4)), '小寒');
    assert.equal(matchSolarTermWindow(localDate(2025, 12, 20)), '冬至');
    assert.equal(matchSolarTermWindow(new Date('nope')), null);
    assert.equal(matchSolarTermWindow(localDate(2026, 4, 20), -1), null);
  });
});
