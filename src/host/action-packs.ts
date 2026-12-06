/**
 * 可开关动作包（Action Packs）与节日时间窗 / 专属工作状态 / 仰睡睡姿的装配解析。
 *
 * 原则：
 * 1. 只启用「包处于激活态且磁盘已有对应 .webm/.mov 素材」的动作，缺素材时不破坏现有行为（优雅降级）。
 * 2. 节日动作包支持 `'auto' | 'on' | 'off'`：`'auto'` 时按春节/中秋/万圣/圣诞/跨年前后 3 天及二十四节气前后 1 天自动启用。
 * 3. `events.workStatus` 在 6 项专属动作各自素材就绪时自动替换对应槽位，否则保留已有回落动作。
 * 4. `sleep` 在「仰睡-开始 / 仰睡-循环 / 仰睡-起来」三段全部就绪时自动追加第 2 套睡姿。
 *
 * 零 class 字段初始化器（避免触发 @oxc-project/runtime helper）。
 * @module dsh-pet/src/host/action-packs
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { entriesAt } from './time-context/lunar.ts';
import { matchSolarTermWindow, SOLAR_TERM_WINDOW_DAYS } from './time-context/solar-terms.ts';

export { matchSolarTermWindow, SOLAR_TERM_WINDOW_DAYS };

export type FestivalPackMode = 'auto' | 'on' | 'off';

export interface ActionPackConfig {
  label: string;
  weight: number;
  enabled: boolean | FestivalPackMode;
  actions: string[];
}

export type ActionPacksConfig = Record<string, ActionPackConfig>;

export interface ActionPackRuntimeMeta {
  id: string;
  label: string;
  enabled: boolean | FestivalPackMode;
  activeNow: boolean;
  total: number;
  ready: number;
  matchedHoliday: string | null;
}

export const FESTIVAL_PACK_ID = 'festival';
export const FESTIVAL_WINDOW_DAYS = 3;

export const DEDICATED_WORK_STATUS_ACTIONS = [
  '工作-歪头思考',
  '工作-狂敲键盘',
  '工作-整理爪印',
  '工作-揣手等审批',
  '工作-撒花庆祝',
  '工作-炸毛冒汗',
] as const;

export const SECOND_SLEEP_SET = {
  start: ['仰睡-开始'],
  loop: ['仰睡-循环'],
  end: ['仰睡-起来'],
} as const;

const TARGET_FESTIVAL_NAMES = new Set(['春节', '中秋节', '万圣夜', '圣诞节', '跨年夜', '元旦']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 创建素材存在性检查器：按优先级目录依次检查 `<name>.webm` / `<name>.mov`。 */
export function createAssetChecker(dirs: readonly string[]): (name: string) => boolean {
  const normalized = dirs.filter((d) => typeof d === 'string' && d.trim() !== '');
  return (name: string): boolean => {
    if (!name) return false;
    for (const dir of normalized) {
      if (existsSync(join(dir, `${name}.webm`)) || existsSync(join(dir, `${name}.mov`))) {
        return true;
      }
    }
    return false;
  };
}

/** 判断指定日期是否落在 春节 / 中秋 / 万圣 / 圣诞 / 跨年 前后 3 天窗口内。 */
export function matchFestivalWindow(date: Date = new Date()): string | null {
  const offsets = [0, -1, 1, -2, 2, -3, 3];
  for (const delta of offsets) {
    const probe = new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta);
    const hits = entriesAt(probe);
    for (const hit of hits) {
      const name = hit.entry.name;
      if (TARGET_FESTIVAL_NAMES.has(name)) {
        return name;
      }
    }
  }
  return null;
}

/** 判定单个动作包当前是否激活（`'auto'` 时匹配主要节日 ±3 天或二十四节气 ±1 天，节日优先）。 */
export function isActionPackActive(
  packId: string,
  enabled: boolean | FestivalPackMode,
  now: Date = new Date(),
): { active: boolean; matchedHoliday: string | null } {
  if (enabled === true || enabled === 'on') {
    return { active: true, matchedHoliday: null };
  }
  if (enabled === false || enabled === 'off') {
    return { active: false, matchedHoliday: null };
  }
  const matchedFestival = matchFestivalWindow(now);
  if (matchedFestival !== null) {
    return { active: true, matchedHoliday: matchedFestival };
  }
  const matchedTerm = packId === FESTIVAL_PACK_ID ? matchSolarTermWindow(now, SOLAR_TERM_WINDOW_DAYS) : null;
  return { active: matchedTerm !== null, matchedHoliday: matchedTerm };
}

/** 校验 `actionPacks` 配置段合法性。 */
export function actionPacksValid(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  for (const [key, rawPack] of Object.entries(value)) {
    if (key.trim() === '' || key.length > 64) return false;
    if (!isPlainObject(rawPack)) return false;
    if (typeof rawPack.label !== 'string' || rawPack.label.trim() === '') return false;
    const weight = Number(rawPack.weight);
    if (!Number.isFinite(weight) || weight < 0) return false;
    const enabled = rawPack.enabled;
    if (typeof enabled !== 'boolean' && enabled !== 'auto' && enabled !== 'on' && enabled !== 'off') {
      return false;
    }
    if (!Array.isArray(rawPack.actions) || rawPack.actions.length === 0) return false;
    if (!rawPack.actions.every((item) => typeof item === 'string' && item.trim() !== '')) return false;
  }
  return true;
}

/** 清洗归一化用户提交的 `actionPacks`（仅在通过 actionPacksValid 校验后调用）。 */
export function normalizeActionPacks(value: Record<string, unknown>): ActionPacksConfig {
  const out: ActionPacksConfig = {};
  for (const [key, rawPack] of Object.entries(value)) {
    const pack = rawPack as Record<string, unknown>;
    const cleanActions: string[] = [];
    for (const item of pack.actions as string[]) {
      const trimmed = item.trim();
      if (trimmed && !cleanActions.includes(trimmed)) cleanActions.push(trimmed);
    }
    out[key.trim()] = {
      label: String(pack.label).trim(),
      weight: Number(pack.weight),
      enabled: pack.enabled as boolean | FestivalPackMode,
      actions: cleanActions,
    };
  }
  return out;
}

function hasSecondSleepSet(sleep: readonly unknown[], expected: typeof SECOND_SLEEP_SET): boolean {
  return sleep.some((item) => {
    if (!isPlainObject(item)) return false;
    const start = Array.isArray(item.start) ? item.start : [];
    const loop = Array.isArray(item.loop) ? item.loop : [];
    const end = Array.isArray(item.end) ? item.end : [];
    return start.includes(expected.start[0]) && loop.includes(expected.loop[0]) && end.includes(expected.end[0]);
  });
}

/**
 * 根据 `entryConf.actionPacks` 与磁盘已有素材，派生生效的 `animations` 与遥测状态列表。
 */
export function resolveEntryActionPacks(
  entryConf: Record<string, unknown>,
  opts: { hasAsset: (name: string) => boolean; now?: Date },
): { animations: Record<string, unknown>; meta: ActionPackRuntimeMeta[] } {
  const now = opts.now ?? new Date();
  const baseAnims = isPlainObject(entryConf.animations) ? entryConf.animations : {};
  const animations: Record<string, unknown> = { ...baseAnims };

  const baseCategories: Array<Record<string, unknown>> = Array.isArray(baseAnims.categories)
    ? (baseAnims.categories as Array<Record<string, unknown>>).map((c) => ({
        ...c,
        actions: Array.isArray(c.actions) ? [...(c.actions as string[])] : [],
      }))
    : [];

  const baseEvents = isPlainObject(baseAnims.events) ? baseAnims.events : {};
  const events: Record<string, unknown> = { ...baseEvents };
  const whisper = Array.isArray(baseEvents.whisper) ? [...(baseEvents.whisper as unknown[])] : undefined;
  const workStatus = Array.isArray(baseEvents.workStatus) ? [...(baseEvents.workStatus as unknown[])] : undefined;

  const meta: ActionPackRuntimeMeta[] = [];
  const rawPacks = entryConf.actionPacks;
  if (isPlainObject(rawPacks) && actionPacksValid(rawPacks)) {
    for (const [packId, rawPack] of Object.entries(rawPacks)) {
      const pack = rawPack as unknown as ActionPackConfig;
      const readyActions = pack.actions.filter((name) => opts.hasAsset(name));
      const { active, matchedHoliday } = isActionPackActive(packId, pack.enabled, now);
      meta.push({
        id: packId,
        label: pack.label,
        enabled: pack.enabled,
        activeNow: active,
        total: pack.actions.length,
        ready: readyActions.length,
        matchedHoliday,
      });
      if (!active || readyActions.length === 0) continue;

      const existingCat = baseCategories.find((c) => String(c.id ?? '') === pack.label);
      if (existingCat) {
        const list = existingCat.actions as string[];
        for (const action of readyActions) {
          if (!list.includes(action)) list.push(action);
        }
      } else {
        baseCategories.push({
          id: pack.label,
          weight: pack.weight,
          actions: [...readyActions],
        });
      }

      if (whisper) {
        for (const action of readyActions) {
          if (!whisper.includes(action)) whisper.push(action);
        }
      }
    }
  }

  if (workStatus && workStatus.length >= DEDICATED_WORK_STATUS_ACTIONS.length) {
    for (let i = 0; i < DEDICATED_WORK_STATUS_ACTIONS.length; i += 1) {
      const dedicated = DEDICATED_WORK_STATUS_ACTIONS[i];
      if (opts.hasAsset(dedicated)) {
        workStatus[i] = dedicated;
      }
    }
    events.workStatus = workStatus;
  }
  if (whisper) events.whisper = whisper;

  animations.categories = baseCategories;
  animations.events = events;

  if (isPlainObject(baseAnims.moves) && Array.isArray(baseAnims.moves.roam)) {
    animations.moves = {
      ...baseAnims.moves,
      roam: (baseAnims.moves.roam as unknown[]).filter(
        (item) => isPlainObject(item) && typeof item.name === 'string' && opts.hasAsset(item.name),
      ),
    };
  }

  if (Array.isArray(baseAnims.sleep)) {
    const sleep = [...baseAnims.sleep];
    const sleepReady =
      opts.hasAsset(SECOND_SLEEP_SET.start[0]) &&
      opts.hasAsset(SECOND_SLEEP_SET.loop[0]) &&
      opts.hasAsset(SECOND_SLEEP_SET.end[0]);
    if (sleepReady && !hasSecondSleepSet(sleep, SECOND_SLEEP_SET)) {
      sleep.push({
        start: [...SECOND_SLEEP_SET.start],
        loop: [...SECOND_SLEEP_SET.loop],
        end: [...SECOND_SLEEP_SET.end],
      });
    }
    animations.sleep = sleep;
  }

  return { animations, meta };
}
