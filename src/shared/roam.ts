/**
 * 屏幕自由漫游：2D 目标点规划、害羞躲鼠标逃逸规划、步态速率同步与多段连走节奏。
 *
 * 纯计算，无 DOM / ref / rAF，可独立单测，供桌面 Helper 与浏览器浮层共用同一份几何与步态口径。
 * @module dsh-pet/src/shared/roam
 */
import { PET_REF_WIDTH } from './constants.ts';
import { rectAtPoint, rectBottom, rectRight, resolveRect } from './displays.ts';
import type { Animations, Rect, RoamConfig, RoamGait, RoamMode, RoamPace } from './types.ts';

/** 漫游范围模式白名单。 */
export const ROAM_MODES: readonly RoamMode[] = ['full', 'edges', 'bottom'] as const;

/** 漫游活跃度白名单。 */
export const ROAM_PACES: readonly RoamPace[] = ['slow', 'normal', 'lively'] as const;

/** 漫游默认配置：默认开启全屏自由乱走、正常溜达，鼠标悬停时停下方便点击。 */
export const DEFAULT_ROAM_CONFIG: RoamConfig = {
  enabled: true,
  mode: 'full',
  pace: 'normal',
  avoidCursor: false,
};

/** 「害羞躲鼠标」两次触发间的冷却时长（ms）：躲完一次后短时间内不继续躲，确保用户随时能点中或右键。 */
export const ROAM_AVOID_COOLDOWN_MS = 4500;

/** 漫游节奏档位参数。 */
export interface RoamPaceProfile {
  speedPxPerSec: number;
  playbackRateMin: number;
  playbackRateMax: number;
  chainMinLegs: number;
  chainMaxLegs: number;
  legPauseMinMs: number;
  legPauseMaxMs: number;
  restMinMs: number;
  restMaxMs: number;
  minDist: number;
  maxDist: number;
  initialMinMs: number;
  initialMaxMs: number;
}

/** 三个活跃度档位的基准速度、倍速范围、连走段数与停歇节奏（距离与速度基准均按 PET_REF_WIDTH 缩放）。 */
export const ROAM_PACE_PROFILES: Readonly<Record<RoamPace, RoamPaceProfile>> = {
  slow: {
    speedPxPerSec: 68,
    playbackRateMin: 0.88,
    playbackRateMax: 0.96,
    chainMinLegs: 2,
    chainMaxLegs: 3,
    legPauseMinMs: 250,
    legPauseMaxMs: 700,
    restMinMs: 3500,
    restMaxMs: 7500,
    minDist: 140,
    maxDist: 360,
    initialMinMs: 1200,
    initialMaxMs: 2000,
  },
  normal: {
    speedPxPerSec: 98,
    playbackRateMin: 0.96,
    playbackRateMax: 1.06,
    chainMinLegs: 3,
    chainMaxLegs: 6,
    legPauseMinMs: 0,
    legPauseMaxMs: 260,
    restMinMs: 2200,
    restMaxMs: 4800,
    minDist: 180,
    maxDist: 520,
    initialMinMs: 600,
    initialMaxMs: 1200,
  },
  lively: {
    speedPxPerSec: 138,
    playbackRateMin: 1.04,
    playbackRateMax: 1.16,
    chainMinLegs: 6,
    chainMaxLegs: 10,
    legPauseMinMs: 0,
    legPauseMaxMs: 120,
    restMinMs: 600,
    restMaxMs: 1800,
    minDist: 240,
    maxDist: 680,
    initialMinMs: 400,
    initialMaxMs: 800,
  },
};

/** 一段 2D 漫游路线规划（与调用方同像素坐标系，坐标指代宠物包围盒中心）。 */
export interface RoamPlan {
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  distance: number;
  durationMs: number;
  desiredFacing: 'left' | 'right';
  speedPxPerSec: number;
  playbackRate: number;
  nativeFacing: 'left' | 'right';
  seamlessLoop: boolean;
  leadSec: number;
  tailSec: number;
}

/** 漫游路线规划输入。 */
export interface PlanRoamInput {
  cx: number;
  cy: number;
  W: number;
  H: number;
  halfW: number;
  halfH: number;
  sideAllow?: number;
  margin: number;
  facing: 'left' | 'right';
  mode: RoamMode;
  pace: RoamPace;
  size: number;
  areas?: Rect[];
  rng?: () => number;
  gait?: RoamGait;
  playbackRate?: number;
}

/** 害羞躲鼠标逃逸规划输入。 */
export interface PlanAvoidCursorInput extends PlanRoamInput {
  cursorX: number;
  cursorY: number;
}

interface WalkableBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  bodyHalfW: number;
}

const clamp = (value: number, min: number, max: number): number =>
  min >= max ? (min + max) / 2 : Math.min(Math.max(value, min), max);

const randBetween = (min: number, max: number, rng: () => number): number =>
  min >= max ? min : min + rng() * (max - min);

/** 把不可信或局部的配置输入归一为完整有效的 RoamConfig。 */
export function normalizeRoamConfig(raw: unknown): RoamConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_ROAM_CONFIG };
  }
  const r = raw as Record<string, unknown>;
  const enabled = typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_ROAM_CONFIG.enabled;
  const mode =
    typeof r.mode === 'string' && (ROAM_MODES as readonly string[]).includes(r.mode)
      ? (r.mode as RoamMode)
      : DEFAULT_ROAM_CONFIG.mode;
  const pace =
    typeof r.pace === 'string' && (ROAM_PACES as readonly string[]).includes(r.pace)
      ? (r.pace as RoamPace)
      : DEFAULT_ROAM_CONFIG.pace;
  const avoidCursor = typeof r.avoidCursor === 'boolean' ? r.avoidCursor : DEFAULT_ROAM_CONFIG.avoidCursor;
  return { enabled, mode, pace, avoidCursor };
}

/** 取活跃度档位参数；未知档位回落到 normal。 */
export function roamPaceProfile(pace: RoamPace): RoamPaceProfile {
  return ROAM_PACE_PROFILES[pace] ?? ROAM_PACE_PROFILES.normal;
}

/** 计算两次大休息之间的停歇等待时间（ms）。 */
export function roamRestDelayMs(pace: RoamPace, rng: () => number = Math.random): number {
  const p = roamPaceProfile(pace);
  return Math.round(randBetween(p.restMinMs, p.restMaxMs, rng));
}

/** 启动后首次起跑的延迟时间（ms）。 */
export function roamInitialDelayMs(pace: RoamPace, rng: () => number = Math.random): number {
  const p = roamPaceProfile(pace);
  return Math.round(randBetween(p.initialMinMs, p.initialMaxMs, rng));
}

/** 计算本轮巡游连走段数（在连走段之间不回待机坐下，保持连续散步体验）。 */
export function roamChainLength(pace: RoamPace, rng: () => number = Math.random): number {
  const p = roamPaceProfile(pace);
  if (p.chainMaxLegs <= p.chainMinLegs) return p.chainMinLegs;
  const span = p.chainMaxLegs - p.chainMinLegs + 1;
  return Math.min(p.chainMaxLegs, p.chainMinLegs + Math.floor(clamp(rng(), 0, 0.999999) * span));
}

/** 计算连走下一段之间的短暂喘息延迟（ms）；0 表示无缝直接接下一段。 */
export function roamLegPauseMs(pace: RoamPace, rng: () => number = Math.random): number {
  const p = roamPaceProfile(pace);
  return Math.round(randBetween(p.legPauseMinMs, p.legPauseMaxMs, rng));
}

/** 根据期望行走方向与素材原生朝向判断是否需要水平镜像（true = scaleX(-1)）。 */
export function roamAnimShouldMirror(
  desiredFacing: 'left' | 'right',
  nativeFacing: 'left' | 'right' = 'left',
): boolean {
  return desiredFacing !== nativeFacing;
}

/** 漫游插值曲线：94% 匀速锁脚巡航 + 6% 极轻柔首尾平滑，消除启停阶段的滑步感。 */
export function roamStepEase(u: number): number {
  const t = clamp(u, 0, 1);
  return 0.94 * t + 0.06 * (0.5 - 0.5 * Math.cos(Math.PI * t));
}

function normalizeGaitEntry(raw: RoamGait): RoamGait | null {
  if (!raw || typeof raw.name !== 'string' || raw.name.trim().length === 0) return null;
  if (!Number.isFinite(raw.speedPxPerSec) || raw.speedPxPerSec <= 0) return null;
  const paces = Array.isArray(raw.paces)
    ? raw.paces.filter((p): p is RoamPace => (ROAM_PACES as readonly string[]).includes(p))
    : undefined;
  const out: RoamGait = {
    name: raw.name.trim(),
    speedPxPerSec: Number(raw.speedPxPerSec),
    seamlessLoop: raw.seamlessLoop !== false,
    nativeFacing: raw.nativeFacing === 'right' ? 'right' : 'left',
  };
  if (paces && paces.length > 0) out.paces = paces;
  if (typeof raw.weight === 'number' && Number.isFinite(raw.weight) && raw.weight > 0) out.weight = raw.weight;
  if (typeof raw.minDist === 'number' && Number.isFinite(raw.minDist) && raw.minDist > 0) out.minDist = raw.minDist;
  if (typeof raw.maxDist === 'number' && Number.isFinite(raw.maxDist) && raw.maxDist > 0) out.maxDist = raw.maxDist;
  if (typeof raw.leadSec === 'number' && Number.isFinite(raw.leadSec) && raw.leadSec >= 0) out.leadSec = raw.leadSec;
  if (typeof raw.tailSec === 'number' && Number.isFinite(raw.tailSec) && raw.tailSec >= 0) out.tailSec = raw.tailSec;
  return out;
}

/**
 * 解析当前宠物可用于屏幕漫游的步态池：
 * 1) 优先读取 animations.moves.roam（带标定脚步速率、seamlessLoop 与 nativeFacing）；
 * 2) 未配置 moves.roam 时回退到 moves.actions（标记 seamlessLoop: false，按参数推算基准速率）。
 */
export function resolveRoamGaits(animations: Animations | undefined | null): RoamGait[] {
  const configured = animations?.moves?.roam;
  if (Array.isArray(configured) && configured.length > 0) {
    const valid = configured.map(normalizeGaitEntry).filter((g): g is RoamGait => g !== null);
    if (valid.length > 0) return valid;
  }
  const actions = animations?.moves?.actions ?? [];
  if (actions.length === 0) return [];
  const def = animations?.moves?.default ?? {};
  const defaultMin = Number(def.minDist) || 45;
  const defaultMax = Number(def.maxDist) || 150;
  const defaultLead = Number(def.leadSec) || 0;
  const defaultTail = Number(def.tailSec) || 0;
  return actions
    .filter((a) => typeof a.name === 'string' && a.name.trim().length > 0)
    .map((a) => {
      const minD = Number(a.params?.minDist ?? defaultMin);
      const maxD = Number(a.params?.maxDist ?? defaultMax);
      const speedPxPerSec = clamp(Math.round((maxD / 150) * 85), 48, 160);
      return {
        name: a.name.trim(),
        speedPxPerSec,
        seamlessLoop: false,
        nativeFacing: 'left',
        minDist: minD > 0 ? minD : undefined,
        maxDist: maxD > 0 ? maxD : undefined,
        leadSec: Math.max(0, Number(a.params?.leadSec ?? defaultLead) || 0),
        tailSec: Math.max(0, Number(a.params?.tailSec ?? defaultTail) || 0),
      };
    });
}

function pickWeightedGait(
  gaits: readonly RoamGait[],
  excludeAnim: string | null | undefined,
  rng: () => number,
): RoamGait {
  const weights = gaits.map((g) => {
    const base = typeof g.weight === 'number' && Number.isFinite(g.weight) && g.weight > 0 ? g.weight : 10;
    return gaits.length > 1 && excludeAnim && g.name === excludeAnim ? base * 0.65 : base;
  });
  const total = weights.reduce((s, w) => s + w, 0) || 1;
  let cursor = clamp(rng(), 0, 0.999999) * total;
  for (let i = 0; i < gaits.length; i++) {
    cursor -= weights[i];
    if (cursor <= 0) return gaits[i];
  }
  return gaits[gaits.length - 1];
}

/** 按当前活跃度与紧急程度挑选一条漫游步态；紧急躲避优先挑高速度档，普通漫游适当降低连续重复率。 */
export function pickRoamGait(
  animations: Animations,
  pace: RoamPace,
  urgent = false,
  excludeAnim?: string | null,
  rng: () => number = Math.random,
): RoamGait | null {
  const all = resolveRoamGaits(animations);
  if (all.length === 0) return null;
  if (urgent) {
    const byFast = [...all].sort((a, b) => b.speedPxPerSec - a.speedPxPerSec);
    const fastPool = byFast.length > 1 ? byFast.slice(0, Math.max(1, Math.ceil(byFast.length / 2))) : byFast;
    return pickWeightedGait(fastPool, excludeAnim, rng);
  }
  const hasExplicitPaceTags = all.some((g) => Array.isArray(g.paces) && g.paces.length > 0);
  let pool: RoamGait[];
  if (hasExplicitPaceTags) {
    const matched = all.filter((g) => !g.paces || g.paces.length === 0 || g.paces.includes(pace));
    pool = matched.length > 0 ? matched : all;
  } else {
    const sorted = [...all].sort((a, b) => a.speedPxPerSec - b.speedPxPerSec);
    if (pace === 'slow') {
      const slowPool = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.67)));
      pool = rng() < 0.85 ? slowPool : sorted;
    } else if (pace === 'lively') {
      const fastPool = sorted.slice(Math.floor(sorted.length / 2));
      pool = rng() < 0.75 ? fastPool : sorted;
    } else {
      pool = sorted;
    }
  }
  return pickWeightedGait(pool, excludeAnim, rng);
}

/** 根据目标距离与活跃度，从动画池挑一段最自然的走/跑动作（moves.roam 就绪时直接委托给 pickRoamGait）。 */
export function pickRoamAnimation(
  animations: Animations,
  distancePx: number,
  pace: RoamPace,
  urgent = false,
  rng: () => number = Math.random,
): string | null {
  if (Array.isArray(animations?.moves?.roam) && animations.moves.roam.length > 0) {
    const chosen = pickRoamGait(animations, pace, urgent, null, rng);
    if (chosen) return chosen.name;
  }
  const actions = animations?.moves?.actions ?? [];
  if (actions.length === 0) return null;
  const defaultMax = Number(animations.moves.default?.maxDist) || 150;
  const sorted = [...actions].sort(
    (a, b) => (Number(a.params?.maxDist) || defaultMax) - (Number(b.params?.maxDist) || defaultMax),
  );
  const happyRun =
    typeof animations.baifan?.[0] === 'string' && animations.baifan[0].length > 0 ? animations.baifan[0] : null;
  if (urgent) {
    if (happyRun && rng() < 0.6) return happyRun;
    return sorted[sorted.length - 1].name;
  }
  if (pace === 'lively' && distancePx >= 260 && happyRun && rng() < 0.4) {
    return happyRun;
  }
  if (pace === 'slow') {
    const slowPool = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.67)));
    const pool = rng() < 0.85 ? slowPool : sorted;
    return pool[Math.floor(rng() * pool.length) % pool.length].name;
  }
  if (pace === 'lively') {
    const fastPool = sorted.slice(Math.floor(sorted.length / 2));
    const pool = rng() < 0.75 ? fastPool : sorted;
    return pool[Math.floor(rng() * pool.length) % pool.length].name;
  }
  if (distancePx >= 300 && sorted.length > 1) {
    const briskPool = sorted.slice(Math.floor(sorted.length / 2));
    const pool = rng() < 0.7 ? briskPool : sorted;
    return pool[Math.floor(rng() * pool.length) % pool.length].name;
  }
  return sorted[Math.floor(rng() * sorted.length) % sorted.length].name;
}

function walkableBounds(area: Rect, halfW: number, halfH: number, sideAllow: number, margin: number): WalkableBounds {
  const bodyHalfW = Math.max(20, halfW - sideAllow);
  const topBound = Math.max(20, halfH * 0.75) + margin;
  const bottomBound = halfH + margin;
  const rawMinX = area.x + bodyHalfW + margin;
  const rawMaxX = rectRight(area) - bodyHalfW - margin - 1;
  const rawMinY = area.y + topBound;
  const rawMaxY = rectBottom(area) - bottomBound - 1;
  const midX = area.x + area.width / 2;
  const midY = area.y + area.height / 2;
  return {
    minX: rawMinX <= rawMaxX ? rawMinX : midX,
    maxX: rawMinX <= rawMaxX ? rawMaxX : midX,
    minY: rawMinY <= rawMaxY ? rawMinY : midY,
    maxY: rawMinY <= rawMaxY ? rawMaxY : midY,
    bodyHalfW,
  };
}

function targetReachable(
  areas: Rect[],
  cx: number,
  cy: number,
  tx: number,
  ty: number,
  bodyHalfW: number,
  margin: number,
): boolean {
  const edgeMargin = Math.max(0, margin - 1);
  if (!rectAtPoint(areas, tx - bodyHalfW - edgeMargin, ty)) return false;
  if (!rectAtPoint(areas, tx + bodyHalfW - edgeMargin, ty)) return false;
  if (areas.length > 1 && !rectAtPoint(areas, (cx + tx) / 2, (cy + ty) / 2)) return false;
  return true;
}

function pickHorizDir(
  cx: number,
  b: WalkableBounds,
  facing: 'left' | 'right',
  minDist: number,
  rng: () => number,
): 1 | -1 {
  const roomRight = b.maxX - cx;
  const roomLeft = cx - b.minX;
  const facingDir: 1 | -1 = facing === 'right' ? 1 : -1;
  const threshold = minDist * 0.7;
  if (facingDir === 1 && roomRight < threshold && roomLeft >= threshold) return -1;
  if (facingDir === -1 && roomLeft < threshold && roomRight >= threshold) return 1;
  if (roomRight >= threshold && roomLeft >= threshold) return rng() < 0.7 ? facingDir : facingDir === 1 ? -1 : 1;
  return roomRight >= roomLeft ? 1 : -1;
}

function clampSlope(
  cy: number,
  rawTy: number,
  dxAbs: number,
  b: WalkableBounds,
  maxRatio: number,
  minAllowance: number,
): number {
  const maxDy = Math.max(minAllowance, dxAbs * maxRatio);
  const sloped = clamp(rawTy, cy - maxDy, cy + maxDy);
  return clamp(sloped, b.minY, b.maxY);
}

type EdgeBand = 'top' | 'right' | 'bottom' | 'left';

function nearestEdge(cx: number, cy: number, b: WalkableBounds): EdgeBand {
  const dTop = Math.abs(cy - b.minY);
  const dBottom = Math.abs(b.maxY - cy);
  const dLeft = Math.abs(cx - b.minX);
  const dRight = Math.abs(b.maxX - cx);
  const min = Math.min(dTop, dBottom, dLeft, dRight);
  if (min === dBottom) return 'bottom';
  if (min === dRight) return 'right';
  if (min === dTop) return 'top';
  return 'left';
}

function sampleEdgeTarget(
  cx: number,
  cy: number,
  b: WalkableBounds,
  facing: 'left' | 'right',
  minDist: number,
  maxDist: number,
  distScale: number,
  rng: () => number,
): { tx: number; ty: number } {
  const bandW = Math.max(70 * distScale, (b.maxX - b.minX) * 0.18);
  const bandH = Math.max(40 * distScale, (b.maxY - b.minY) * 0.16);
  const curEdge = nearestEdge(cx, cy, b);
  const order: readonly EdgeBand[] = ['top', 'right', 'bottom', 'left'];
  const idx = order.indexOf(curEdge);
  const step = rng();
  let nextEdge: EdgeBand = curEdge;
  if (step >= 0.55 && step < 0.78) nextEdge = order[(idx + 1) % 4];
  else if (step >= 0.78) nextEdge = order[(idx + 3) % 4];

  if (nextEdge === 'top' || nextEdge === 'bottom') {
    const dirX = pickHorizDir(cx, b, facing, minDist, rng);
    const tx = clamp(cx + dirX * randBetween(minDist, maxDist, rng), b.minX, b.maxX);
    const bandYMin = nextEdge === 'top' ? b.minY : Math.max(b.minY, b.maxY - bandH);
    const bandYMax = nextEdge === 'top' ? Math.min(b.maxY, b.minY + bandH) : b.maxY;
    const rawTy = randBetween(bandYMin, bandYMax, rng);
    const ty = clampSlope(cy, rawTy, Math.abs(tx - cx), b, 0.8, 24);
    return { tx, ty };
  }

  const bandXMin = nextEdge === 'left' ? b.minX : Math.max(b.minX, b.maxX - bandW);
  const bandXMax = nextEdge === 'left' ? Math.min(b.maxX, b.minX + bandW) : b.maxX;
  const minHorizStep = Math.min((bandXMax - bandXMin) * 0.45, 60 * distScale);
  let tx = randBetween(bandXMin, bandXMax, rng);
  if (Math.abs(tx - cx) < minHorizStep && bandXMax - bandXMin >= minHorizStep) {
    tx = cx - bandXMin >= bandXMax - cx ? Math.max(bandXMin, cx - minHorizStep) : Math.min(bandXMax, cx + minHorizStep);
  }
  const roomDown = b.maxY - cy;
  const roomUp = cy - b.minY;
  const dirY: 1 | -1 = roomDown > roomUp ? (rng() < 0.75 ? 1 : -1) : rng() < 0.75 ? -1 : 1;
  const rawTy = clamp(cy + dirY * randBetween(minDist * 0.7, maxDist * 0.9, rng), b.minY, b.maxY);
  const ty = clampSlope(cy, rawTy, Math.max(minHorizStep, Math.abs(tx - cx)), b, 0.72, 24);
  return { tx, ty };
}

function resolvePlanMotion(
  profile: RoamPaceProfile,
  distScale: number,
  gait: RoamGait | undefined,
  explicitRate: number | undefined,
  urgent: boolean,
  rng: () => number,
): {
  speedPxPerSec: number;
  playbackRate: number;
  nativeFacing: 'left' | 'right';
  seamlessLoop: boolean;
  leadSec: number;
  tailSec: number;
} {
  let playbackRate = 1;
  if (typeof explicitRate === 'number' && Number.isFinite(explicitRate)) {
    playbackRate = clamp(explicitRate, 0.85, 1.2);
  } else if (gait) {
    const rawRate = urgent
      ? Math.max(1.08, profile.playbackRateMax)
      : randBetween(profile.playbackRateMin, profile.playbackRateMax, rng);
    playbackRate = Math.round(clamp(rawRate, 0.85, 1.2) * 100) / 100;
  }
  const baseSpeed = gait
    ? gait.speedPxPerSec * playbackRate
    : urgent
      ? Math.max(profile.speedPxPerSec, 115) * 1.35
      : profile.speedPxPerSec;
  return {
    speedPxPerSec: baseSpeed * distScale,
    playbackRate,
    nativeFacing: gait?.nativeFacing === 'right' ? 'right' : 'left',
    seamlessLoop: gait ? gait.seamlessLoop !== false : false,
    leadSec: Math.max(0, Number(gait?.leadSec) || 0),
    tailSec: Math.max(0, Number(gait?.tailSec) || 0),
  };
}

function buildPlan(
  cx: number,
  cy: number,
  tx: number,
  ty: number,
  facing: 'left' | 'right',
  motion: ReturnType<typeof resolvePlanMotion>,
): RoamPlan {
  const distance = Math.hypot(tx - cx, ty - cy);
  const durationMs = Math.max(250, Math.round((distance / Math.max(10, motion.speedPxPerSec)) * 1000));
  const desiredFacing: 'left' | 'right' = Math.abs(tx - cx) > 4 ? (tx > cx ? 'right' : 'left') : facing;
  return {
    startX: cx,
    startY: cy,
    targetX: tx,
    targetY: ty,
    distance,
    durationMs,
    desiredFacing,
    speedPxPerSec: motion.speedPxPerSec,
    playbackRate: motion.playbackRate,
    nativeFacing: motion.nativeFacing,
    seamlessLoop: motion.seamlessLoop,
    leadSec: motion.leadSec,
    tailSec: motion.tailSec,
  };
}

/**
 * 规划下一段 2D 屏幕自由漫游路线。
 * - full：全屏工作区内自由斜向漫步，沿更平缓坡度（<=24°）上下走动，近边自动掉头；
 * - edges：沿屏幕上/右/下/左边缘带巡游，要求足够横向水平分量，杜绝纯竖直电梯漂浮；
 * - bottom：若当前不在底边则斜向走到任务栏上方，随后沿底边左右散步。
 */
export function planRoamTarget(o: PlanRoamInput): RoamPlan | null {
  const rng = o.rng ?? Math.random;
  const areas = o.areas && o.areas.length > 0 ? o.areas : [{ x: 0, y: 0, width: o.W, height: o.H }];
  const currentArea = resolveRect(areas, o.cx, o.cy) ?? areas[0];
  if (!currentArea) return null;

  const profile = roamPaceProfile(o.pace);
  const distScale = Math.max(0.4, o.size / PET_REF_WIDTH);
  const rawMin = o.gait?.minDist ?? profile.minDist;
  const rawMax = Math.max(rawMin, o.gait?.maxDist ?? profile.maxDist);
  const minDist = rawMin * distScale;
  const maxDist = rawMax * distScale;
  const minEffective = 28 * distScale;
  const motion = resolvePlanMotion(profile, distScale, o.gait, o.playbackRate, false, rng);
  const sideAllow = o.sideAllow ?? 0;

  for (let attempt = 0; attempt < 16; attempt++) {
    let targetArea = currentArea;
    if ((o.mode === 'full' || o.mode === 'edges') && areas.length > 1 && attempt < 6 && rng() < 0.35) {
      targetArea = areas[Math.floor(rng() * areas.length) % areas.length];
    }
    const b = walkableBounds(targetArea, o.halfW, o.halfH, sideAllow, o.margin);
    let tx: number;
    let ty: number;

    if (o.mode === 'bottom') {
      const stripTop = Math.max(b.minY, b.maxY - 24);
      const dirX = pickHorizDir(o.cx, b, o.facing, minDist, rng);
      tx = clamp(o.cx + dirX * randBetween(minDist, maxDist, rng), b.minX, b.maxX);
      const rawTy = randBetween(stripTop, b.maxY, rng);
      ty = o.cy < stripTop ? clampSlope(o.cy, rawTy, Math.abs(tx - o.cx), b, 0.45, 28) : rawTy;
    } else if (o.mode === 'edges') {
      ({ tx, ty } = sampleEdgeTarget(o.cx, o.cy, b, o.facing, minDist, maxDist, distScale, rng));
    } else {
      const dirX =
        targetArea === currentArea
          ? pickHorizDir(o.cx, b, o.facing, minDist, rng)
          : txDirectionToArea(o.cx, targetArea);
      const dist = randBetween(minDist, maxDist, rng);
      const angle = (rng() * 2 - 1) * 0.42;
      const rawTx =
        targetArea === currentArea ? o.cx + dirX * Math.cos(angle) * dist : randBetween(b.minX, b.maxX, rng);
      tx = clamp(rawTx, b.minX, b.maxX);
      const rawTy = targetArea === currentArea ? o.cy + Math.sin(angle) * dist : randBetween(b.minY, b.maxY, rng);
      ty = clampSlope(o.cy, rawTy, Math.abs(tx - o.cx), b, 0.45, 24);
    }

    if (Math.hypot(tx - o.cx, ty - o.cy) < minEffective) continue;
    if (!targetReachable(areas, o.cx, o.cy, tx, ty, b.bodyHalfW, o.margin)) continue;
    return buildPlan(o.cx, o.cy, tx, ty, o.facing, motion);
  }

  // 确定性兜底：直接往当前屏可行区域较宽一侧走一段
  const b = walkableBounds(currentArea, o.halfW, o.halfH, sideAllow, o.margin);
  const tx = o.cx - b.minX >= b.maxX - o.cx ? b.minX : b.maxX;
  const fallbackY = o.mode === 'bottom' ? b.maxY : (b.minY + b.maxY) / 2;
  const ty = clampSlope(o.cy, fallbackY, Math.abs(tx - o.cx), b, 0.45, 24);
  if (Math.hypot(tx - o.cx, ty - o.cy) < minEffective) return null;
  if (!targetReachable(areas, o.cx, o.cy, tx, ty, b.bodyHalfW, o.margin)) return null;
  return buildPlan(o.cx, o.cy, tx, ty, o.facing, motion);
}

function txDirectionToArea(cx: number, area: Rect): 1 | -1 {
  const center = area.x + area.width / 2;
  return center >= cx ? 1 : -1;
}

/**
 * 规划「害羞躲鼠标」的短距离逃逸路线：远离光标、留在允许的工作区与漫游模式范围内。
 */
export function planAvoidCursorTarget(o: PlanAvoidCursorInput): RoamPlan | null {
  const rng = o.rng ?? Math.random;
  const areas = o.areas && o.areas.length > 0 ? o.areas : [{ x: 0, y: 0, width: o.W, height: o.H }];
  const area = resolveRect(areas, o.cx, o.cy) ?? areas[0];
  if (!area) return null;

  const profile = roamPaceProfile(o.pace);
  const distScale = Math.max(0.4, o.size / PET_REF_WIDTH);
  const minEffective = 28 * distScale;
  const motion = resolvePlanMotion(profile, distScale, o.gait, o.playbackRate, true, rng);
  const b = walkableBounds(area, o.halfW, o.halfH, o.sideAllow ?? 0, o.margin);

  let dirX: 1 | -1 = o.cx >= o.cursorX ? 1 : -1;
  const roomDir = dirX === 1 ? b.maxX - o.cx : o.cx - b.minX;
  const roomOpp = dirX === 1 ? o.cx - b.minX : b.maxX - o.cx;
  if (roomDir < 80 * distScale && roomOpp > roomDir) {
    dirX = dirX === 1 ? -1 : 1;
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const dist = randBetween(135, 240, rng) * distScale;
    const tx = clamp(o.cx + dirX * dist, b.minX, b.maxX);
    let rawTy: number;
    if (o.mode === 'bottom') {
      const stripTop = Math.max(b.minY, b.maxY - 24);
      rawTy = randBetween(stripTop, b.maxY, rng);
    } else {
      const dirY = o.cy >= o.cursorY ? 1 : -1;
      rawTy = o.cy + dirY * randBetween(0.2, 0.45, rng) * Math.abs(tx - o.cx);
    }
    const ty = clampSlope(o.cy, rawTy, Math.abs(tx - o.cx), b, 0.55, 24);
    if (Math.hypot(tx - o.cx, ty - o.cy) < minEffective) continue;
    if (!targetReachable(areas, o.cx, o.cy, tx, ty, b.bodyHalfW, o.margin)) continue;
    return buildPlan(o.cx, o.cy, tx, ty, o.facing, motion);
  }
  return null;
}
