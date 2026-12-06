/**
 * 全动作演示模式（Showcase / Parade Mode）：按逻辑分组去重收集全部可用动作，
 * 并以纯状态机驱动播放顺序、暂停/继续、上/下一支、异常素材跳过与完成收尾文案。
 *
 * 纯函数、零 DOM/React 依赖；桌面端（经 shared-core.js）与浏览器端共用同一份队列与状态机。
 * @module dsh-pet/src/shared/showcase
 */
import type { Animations, SleepSet } from './types.ts';

/** 演示队列中的一条动作记录。 */
export interface ShowcaseItem {
  /** 动画文件名（不含扩展名）。 */
  name: string;
  /** 所属展示分组标题（用于气泡抬头显示）。 */
  group: string;
}

/** 演示模式运行时状态。 */
export interface ShowcaseState {
  active: boolean;
  paused: boolean;
  items: ShowcaseItem[];
  index: number;
  skipped: number;
}

/** 空闲态常量。 */
export const SHOWCASE_IDLE: ShowcaseState = {
  active: false,
  paused: false,
  items: [],
  index: 0,
  skipped: 0,
};

const EVENT_GROUP_LABELS: Readonly<Record<string, string>> = {
  workStatus: '工作状态',
  whisper: '碎碎念',
  balance: '余额档位',
};

const PREFERRED_EVENT_KEYS: readonly string[] = ['workStatus', 'whisper', 'balance'];

function pushItem(out: ShowcaseItem[], seen: Set<string>, rawName: unknown, group: string): void {
  if (typeof rawName !== 'string') return;
  const name = rawName.trim();
  if (!name || seen.has(name)) return;
  seen.add(name);
  out.push({ name, group });
}

/**
 * 按逻辑顺序收集并去重全部可演示动画：
 * 1. 待机 → 2. 转向 → 3. 拖拽 → 4. 点击回应 → 5. 漫游移动 →
 * 6. 随机动作分类（含已激活 actionPacks）→ 7. 事件反应 → 8. 睡姿（开始/循环/起来）→ 9. 吃白饭。
 */
export function collectShowcaseAnimations(animations: Animations | null | undefined): ShowcaseItem[] {
  if (!animations || typeof animations !== 'object') return [];
  const out: ShowcaseItem[] = [];
  const seen = new Set<string>();

  const pushPool = (pool: unknown, group: string): void => {
    if (!Array.isArray(pool)) return;
    for (const entry of pool) pushItem(out, seen, entry, group);
  };

  // 1-4 基础与互动
  pushPool(animations.idle, '待机');
  pushPool(animations.turn, '转向');
  pushPool(animations.drag, '拖拽');
  pushPool(animations.clicks, '点击回应');

  // 5. 漫游与移动步态
  const moves = animations.moves;
  if (moves && typeof moves === 'object') {
    if (Array.isArray(moves.roam)) {
      for (const spec of moves.roam) {
        if (spec && typeof spec === 'object') pushItem(out, seen, spec.name, '漫游移动');
      }
    }
    if (Array.isArray(moves.actions)) {
      for (const spec of moves.actions) {
        if (spec && typeof spec === 'object') pushItem(out, seen, spec.name, '漫游移动');
      }
    }
  }

  // 6. 分类动作（含内置分类及已解锁磁盘就绪的 actionPacks）
  if (Array.isArray(animations.categories)) {
    for (const cat of animations.categories) {
      if (!cat || typeof cat !== 'object') continue;
      const group = typeof cat.id === 'string' && cat.id.trim() ? cat.id.trim() : '动作分类';
      pushPool(cat.actions, group);
    }
  }

  // 7. 事件反应
  const events = animations.events;
  if (events && typeof events === 'object') {
    const keys = [
      ...PREFERRED_EVENT_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(events, k)),
      ...Object.keys(events).filter((k) => !PREFERRED_EVENT_KEYS.includes(k)),
    ];
    for (const key of keys) {
      const pool = events[key];
      if (!Array.isArray(pool)) continue;
      const group = EVENT_GROUP_LABELS[key] ?? key;
      for (const slot of pool) {
        if (Array.isArray(slot)) {
          for (const candidate of slot) pushItem(out, seen, candidate, group);
        } else {
          pushItem(out, seen, slot, group);
        }
      }
    }
  }

  // 8. 睡觉三段连贯演示（start -> loop -> end）
  if (Array.isArray(animations.sleep)) {
    for (const rawSet of animations.sleep) {
      const set = rawSet as SleepSet | undefined;
      if (!set || typeof set !== 'object') continue;
      pushPool(set.start, '睡觉');
      pushPool(set.loop, '睡觉');
      pushPool(set.end, '睡觉');
    }
  }

  // 9. 内置玩法「吃白饭」（若配置）
  pushPool(animations.baifan, '吃白饭');

  return out;
}

/** 启动一次全动作演示；没有可播动作时保持空闲态。 */
export function startShowcase(animations: Animations | null | undefined): ShowcaseState {
  const items = collectShowcaseAnimations(animations);
  if (items.length === 0) return SHOWCASE_IDLE;
  return {
    active: true,
    paused: false,
    items,
    index: 0,
    skipped: 0,
  };
}

/** 读取当前正在演示的动作条；非激活或越界返回 null。 */
export function currentShowcaseItem(state: ShowcaseState): ShowcaseItem | null {
  if (!state.active || state.index < 0 || state.index >= state.items.length) return null;
  return state.items[state.index] ?? null;
}

/**
 * 推进到下一支动作；播完最后一支时返回 done=true 与空闲态。
 */
export function advanceShowcase(
  state: ShowcaseState,
  opts?: { skipped?: boolean },
): { state: ShowcaseState; done: boolean; total: number; skipped: number } {
  const skipped = state.skipped + (opts?.skipped === true ? 1 : 0);
  if (!state.active || state.items.length === 0) {
    return { state: SHOWCASE_IDLE, done: true, total: 0, skipped };
  }
  const nextIndex = state.index + 1;
  if (nextIndex >= state.items.length) {
    return {
      state: SHOWCASE_IDLE,
      done: true,
      total: state.items.length,
      skipped,
    };
  }
  return {
    state: {
      active: true,
      paused: false,
      items: state.items,
      index: nextIndex,
      skipped,
    },
    done: false,
    total: state.items.length,
    skipped,
  };
}

/** 手动切换上/下一支（索引夹取在 [0, length - 1]，且恢复播放）。 */
export function stepShowcase(state: ShowcaseState, delta: -1 | 1): ShowcaseState {
  if (!state.active || state.items.length === 0) return state;
  const clamped = Math.max(0, Math.min(state.items.length - 1, state.index + delta));
  return {
    ...state,
    index: clamped,
    paused: false,
  };
}

/** 切换暂停/继续状态。 */
export function toggleShowcasePause(state: ShowcaseState): ShowcaseState {
  if (!state.active) return state;
  return {
    ...state,
    paused: !state.paused,
  };
}

/** 停止演示并归零状态。 */
export function stopShowcase(): ShowcaseState {
  return SHOWCASE_IDLE;
}

/** 当前演示进度百分比（0..100）。 */
export function showcaseProgressPercent(state: ShowcaseState): number {
  if (!state.active || state.items.length === 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((state.index + 1) / state.items.length) * 100)));
}

/** 格式化气泡顶部进度与分组标题。 */
export function formatShowcaseHeader(state: ShowcaseState): string {
  const item = currentShowcaseItem(state);
  if (!item) return '';
  return `动作演示 ${state.index + 1}/${state.items.length} · ${item.group}${state.paused ? '（已暂停）' : ''}`;
}

/** 格式化整轮演示自然完成后的收尾气泡文案。 */
export function formatShowcaseDoneText(total: number, skipped = 0): string {
  if (skipped > 0) {
    return `动作演示完啦（共 ${total} 支，跳过 ${skipped} 支异常素材）～`;
  }
  return `全部 ${total} 支动作演示完啦～`;
}
