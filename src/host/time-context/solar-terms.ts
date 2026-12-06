/**
 * 农历二十四节气（1900–2100）纯函数天文计算与时间窗匹配。
 *
 * 算法依据 Jean Meeus《Astronomical Algorithms》第 25 章视太阳黄经，
 * 牛顿迭代收敛至 `< 1` 分钟精度并按北京时间（UTC+8）落盘公历日期。
 * 零外部依赖、零磁盘 IO、零 class 字段初始化器。
 * @module dsh-pet/src/host/time-context/solar-terms
 */

/** 二十四节气标准中文名（春始至冬终，共 24 项）。 */
export type SolarTermName =
  | '立春'
  | '雨水'
  | '惊蛰'
  | '春分'
  | '清明'
  | '谷雨'
  | '立夏'
  | '小满'
  | '芒种'
  | '夏至'
  | '小暑'
  | '大暑'
  | '立秋'
  | '处暑'
  | '白露'
  | '秋分'
  | '寒露'
  | '霜降'
  | '立冬'
  | '小雪'
  | '大雪'
  | '冬至'
  | '小寒'
  | '大寒';

/** 全部二十四节气（按春季立春起排至大寒止）。 */
export const SOLAR_TERM_NAMES: readonly SolarTermName[] = [
  '立春',
  '雨水',
  '惊蛰',
  '春分',
  '清明',
  '谷雨',
  '立夏',
  '小满',
  '芒种',
  '夏至',
  '小暑',
  '大暑',
  '立秋',
  '处暑',
  '白露',
  '秋分',
  '寒露',
  '霜降',
  '立冬',
  '小雪',
  '大雪',
  '冬至',
  '小寒',
  '大寒',
] as const;

/** 节气在节日动作包 `auto` 模式下的默认触发窗口（前后各 1 天）。 */
export const SOLAR_TERM_WINDOW_DAYS = 1;

interface CalendarTermSpec {
  readonly name: SolarTermName;
  readonly targetDeg: number;
  readonly approxMonth: number;
  readonly approxDay: number;
}

/** 公历年内（1 月小寒 → 12 月冬至）24 节气目标太阳视黄经与初估公历月日。 */
const TERMS_BY_CALENDAR_YEAR: readonly CalendarTermSpec[] = [
  { name: '小寒', targetDeg: 285, approxMonth: 1, approxDay: 5 },
  { name: '大寒', targetDeg: 300, approxMonth: 1, approxDay: 20 },
  { name: '立春', targetDeg: 315, approxMonth: 2, approxDay: 4 },
  { name: '雨水', targetDeg: 330, approxMonth: 2, approxDay: 19 },
  { name: '惊蛰', targetDeg: 345, approxMonth: 3, approxDay: 5 },
  { name: '春分', targetDeg: 0, approxMonth: 3, approxDay: 20 },
  { name: '清明', targetDeg: 15, approxMonth: 4, approxDay: 5 },
  { name: '谷雨', targetDeg: 30, approxMonth: 4, approxDay: 20 },
  { name: '立夏', targetDeg: 45, approxMonth: 5, approxDay: 5 },
  { name: '小满', targetDeg: 60, approxMonth: 5, approxDay: 21 },
  { name: '芒种', targetDeg: 75, approxMonth: 6, approxDay: 5 },
  { name: '夏至', targetDeg: 90, approxMonth: 6, approxDay: 21 },
  { name: '小暑', targetDeg: 105, approxMonth: 7, approxDay: 7 },
  { name: '大暑', targetDeg: 120, approxMonth: 7, approxDay: 23 },
  { name: '立秋', targetDeg: 135, approxMonth: 8, approxDay: 7 },
  { name: '处暑', targetDeg: 150, approxMonth: 8, approxDay: 23 },
  { name: '白露', targetDeg: 165, approxMonth: 9, approxDay: 7 },
  { name: '秋分', targetDeg: 180, approxMonth: 9, approxDay: 23 },
  { name: '寒露', targetDeg: 195, approxMonth: 10, approxDay: 8 },
  { name: '霜降', targetDeg: 210, approxMonth: 10, approxDay: 23 },
  { name: '立冬', targetDeg: 225, approxMonth: 11, approxDay: 7 },
  { name: '小雪', targetDeg: 240, approxMonth: 11, approxDay: 22 },
  { name: '大雪', targetDeg: 255, approxMonth: 12, approxDay: 7 },
  { name: '冬至', targetDeg: 270, approxMonth: 12, approxDay: 22 },
];

export interface SolarTermDate {
  readonly name: SolarTermName;
  readonly month: number;
  readonly day: number;
}

const DEG_TO_RAD = Math.PI / 180;
const BEIJING_OFFSET_MS = 8 * 3600_000;
const MEAN_SOLAR_MOTION_DEG_PER_DAY = 0.985647;

const yearListCache = new Map<number, readonly SolarTermDate[]>();
const yearMapCache = new Map<number, Map<string, SolarTermName>>();

/** 公历年月日（0h UTC）转儒略日 JD。 */
function gregorianToJD(year: number, month: number, day: number): number {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5;
}

/** 地球自转时差 ΔT（TT - UT，单位秒；覆盖 1900–2100，Espenak-Meeus 多项式）。 */
function deltaTSeconds(year: number): number {
  if (year >= 2018 && year <= 2032) return 69.2;
  if (year < 1920) {
    const t = year - 1900;
    return -2.79 + 1.494119 * t - 0.0598939 * t * t + 0.0061966 * t * t * t - 0.000197 * t * t * t * t;
  }
  if (year < 1941) {
    const t = year - 1920;
    return 21.2 + 0.84493 * t - 0.0761 * t * t + 0.0020936 * t * t * t;
  }
  if (year < 1961) {
    const t = year - 1950;
    return 29.07 + 0.407 * t - (t * t) / 233 + (t * t * t) / 2547;
  }
  if (year < 1986) {
    const t = year - 1975;
    return 45.45 + 1.067 * t - (t * t) / 260 - (t * t * t) / 718;
  }
  if (year < 2005) {
    const t = year - 2000;
    return 63.86 + 0.3345 * t - 0.060374 * t * t + 0.0017275 * t * t * t + 0.000651814 * t * t * t * t;
  }
  if (year < 2051) {
    const t = year - 2000;
    return 62.92 + 0.32217 * t + 0.005589 * t * t;
  }
  // 2051–2100：Espenak-Meeus 多项式
  const u = (year - 1820) / 100;
  return -20 + 32 * u * u - 0.5628 * (2150 - year);
}

/** Meeus Ch.25：指定力学时儒略日 jdTT 的地心视太阳黄经（0–360°）。 */
function apparentSolarLongitudeDeg(jdTT: number): number {
  const T = (jdTT - 2451545.0) / 36525.0;
  const L0 = 280.46646 + T * (36000.76983 + 0.0003032 * T);
  const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) * DEG_TO_RAD;
  const C =
    (1.914602 - T * (0.004817 + 0.000014 * T)) * Math.sin(M) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * M) +
    0.000289 * Math.sin(3 * M);
  const omega = (125.04 - 1934.136 * T) * DEG_TO_RAD;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega);
  return ((lambda % 360) + 360) % 360;
}

function computeYearData(year: number): { list: readonly SolarTermDate[]; map: Map<string, SolarTermName> } {
  const list: SolarTermDate[] = [];
  const map = new Map<string, SolarTermName>();
  const dtMs = deltaTSeconds(year) * 1000;

  for (const spec of TERMS_BY_CALENDAR_YEAR) {
    let jd = gregorianToJD(year, spec.approxMonth, spec.approxDay);
    for (let iter = 0; iter < 6; iter++) {
      const lon = apparentSolarLongitudeDeg(jd);
      const diff = ((spec.targetDeg - lon + 540) % 360) - 180;
      jd += diff / MEAN_SOLAR_MOTION_DEG_PER_DAY;
    }
    const utcMs = (jd - 2440587.5) * 86400_000 - dtMs;
    const bj = new Date(utcMs + BEIJING_OFFSET_MS);
    const month = bj.getUTCMonth() + 1;
    const day = bj.getUTCDate();
    list.push({ name: spec.name, month, day });
    map.set(`${month}-${day}`, spec.name);
  }

  yearListCache.set(year, list);
  yearMapCache.set(year, map);
  return { list, map };
}

function getYearMap(year: number): Map<string, SolarTermName> {
  const cached = yearMapCache.get(year);
  if (cached) return cached;
  return computeYearData(year).map;
}

/** 返回指定公历年份（建议 1900–2100）按时间先后排列的全部 24 个节气（北京时间月日）。 */
export function solarTermsOfYear(year: number): readonly SolarTermDate[] {
  const cached = yearListCache.get(year);
  if (cached) return cached;
  return computeYearData(year).list;
}

/** 返回指定日期当天命中的节气名（按北京时间天文交节公历日）；非节气日或非法 Date 返回 `null`。 */
export function solarTermAt(date: Date): SolarTermName | null {
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getFullYear();
  const key = `${date.getMonth() + 1}-${date.getDate()}`;
  return getYearMap(year).get(key) ?? null;
}

/**
 * 判断指定日期是否落在任一节气前后 `windowDays` 天窗口内（默认 ±1 天）。
 * 优先返回当天，其次按距离由近及远探测（0, -1, +1, ...）。
 */
export function matchSolarTermWindow(
  date: Date = new Date(),
  windowDays: number = SOLAR_TERM_WINDOW_DAYS,
): SolarTermName | null {
  if (Number.isNaN(date.getTime()) || !Number.isFinite(windowDays) || windowDays < 0) return null;
  const maxOffset = Math.floor(windowDays);
  const offsets = [0];
  for (let d = 1; d <= maxOffset; d++) {
    offsets.push(-d, d);
  }
  for (const delta of offsets) {
    const probe = new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta);
    const hit = solarTermAt(probe);
    if (hit !== null) return hit;
  }
  return null;
}
