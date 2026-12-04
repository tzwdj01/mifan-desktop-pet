/**
 * 浏览器半侧 2D 屏幕自由漫游驱动：全屏乱走 / 绕边巡游 / 底边散步、步态速率锁定（playbackRate + 匀速巡航）、
 * 多段连走不停顿、工作状态自动暂停与恢复、悬停停步 / 害羞躲鼠标。
 *
 * 与桌面 Helper 的 runtime/electron-helper/sprite/roam.js 共用 shared/roam 的同一套几何与步态口径；
 * 不修改既有 walk.ts（1D 走位与对应单测保持原样）。
 * @module dsh-pet/src/client/pet/motion/roam
 */
import { HIT_BOX } from '../../../shared/constants.ts';
import { pick, poolIncludes } from '../../../shared/pickers.ts';
import {
  DEFAULT_ROAM_CONFIG,
  ROAM_AVOID_COOLDOWN_MS,
  normalizeRoamConfig,
  pickRoamBoutGait,
  pickRoamGait,
  planAvoidCursorTarget,
  planRoamTarget,
  resolveRoamGaits,
  roamAnimShouldMirror,
  roamChainLength,
  roamInitialDelayMs,
  roamLegPauseMs,
  roamRestDelayMs,
  roamStepEase,
  type RoamPlan,
} from '../../../shared/roam.ts';
import type { Animations, RoamConfig, RoamGait, RoamMode } from '../../../shared/types.ts';
import type { BoxPoint } from './geometry.ts';

/** 浏览器侧 2D 漫游所需几何（px）。 */
export interface RoamMetrics {
  size: number;
  halfW: number;
  halfH: number;
  sideAllow: number;
}

/** 2D 漫游驱动依赖：全部按取值函数读取最新状态，避免捕获陈旧闭包。 */
export interface RoamDeps {
  root(): HTMLDivElement | null;
  center(): { x: number; y: number };
  metrics(): RoamMetrics;
  animations(): Animations;
  facing(): 'left' | 'right';
  setFacing(next: 'left' | 'right'): void;
  viewport(): { width: number; height: number };
  /** 是否被固定位置、工作状态、拖拽、飞行、冻结、睡觉、弹窗或菜单阻塞。 */
  isBlocked(): boolean;
  /** 仅用于避开工作/点击等正在演出的短动画，不阻止常规调度。 */
  currentAnim(): string;
  /** 可选：取当前前台 `<video>`，用于复用同款无缝循环、控制倍速与复原。 */
  frontVideo?(): HTMLVideoElement | null;
  initialRoam?: unknown;
  play(anim: string, once: boolean): void;
  setBox(box: BoxPoint): void;
  commit(center: { rx: number; ry: number }): void;
  /** 可选：帧间同步归一化中心 ref，防止读旧 centerRef。 */
  commitLive?(center: { rx: number; ry: number }): void;
}

/** 2D 漫游驱动对外接口。 */
export interface Roam {
  hasPending(): boolean;
  start(el?: HTMLVideoElement | null): void;
  onTurnEnded(): boolean;
  stopMotion(): void;
  clearTimer(): void;
  schedule(delayMs?: number): void;
  ensureScheduled(delayMs?: number): void;
  startLoop(): void;
  getConfig(): RoamConfig;
  applyConfig(raw: unknown): void;
  setRuntime(patch: Partial<RoamConfig>): void;
  setMode(mode: RoamMode): void;
  toggleEnabled(): void;
  onHoverChange(hovered: boolean): void;
  onPointerMove(clientX: number, clientY: number): void;
  isActive(): boolean;
  isBusyAnim(): boolean;
  dispose(): void;
}

interface PendingRoam {
  plan: RoamPlan;
  anim: string;
  waitingTurn: boolean;
  urgent: boolean;
}

/**
 * 创建浏览器半侧 2D 屏幕自由漫游驱动。
 *
 * @param deps - 运行时几何、状态判断与动画回调。
 */
export function createRoam(deps: RoamDeps): Roam {
  let config: RoamConfig = normalizeRoamConfig(deps.initialRoam ?? DEFAULT_ROAM_CONFIG);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let frame: number | null = null;
  let token = 0;
  let active = false;
  let activeUrgent = false;
  let chainLeft = 0;
  let activeGait: RoamGait | null = null;
  let lastBoutGait: string | null = null;
  let pending: PendingRoam | null = null;
  let hovered = false;
  let lastAvoidAt = -Infinity;
  let lastCenter: { x: number; y: number } | null = null;
  let disposed = false;

  const isBusyAnim = (): boolean => {
    const cur = deps.currentAnim();
    if (!cur) return false;
    const anims = deps.animations();
    if (anims.idle.includes(cur)) return false;
    return anims.clicks.includes(cur) || anims.drag.includes(cur) || poolIncludes(anims.events?.whisper ?? [], cur);
  };

  const canStart = (ignoreHover = false): boolean => {
    if (disposed || !config.enabled) return false;
    if (deps.isBlocked()) return false;
    if (!ignoreHover && hovered) return false;
    if (active || pending !== null) return false;
    return resolveRoamGaits(deps.animations()).length > 0;
  };

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const stopMotion = (): void => {
    pending = null;
    token += 1;
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    const front = deps.frontVideo?.() ?? null;
    if (front) front.playbackRate = 1;
    if (active && lastCenter !== null) {
      const vp = deps.viewport();
      if (vp.width > 0 && vp.height > 0) {
        deps.commit({ rx: lastCenter.x / vp.width, ry: lastCenter.y / vp.height });
      }
    }
    active = false;
    activeUrgent = false;
    chainLeft = 0;
    activeGait = null;
    lastCenter = null;
  };

  const launch = (plan: RoamPlan, gait: RoamGait, urgent: boolean): void => {
    const preservedChain = urgent ? 0 : chainLeft;
    clearTimer();
    stopMotion();
    chainLeft = preservedChain > 0 ? preservedChain : urgent ? 0 : roamChainLength(config.pace);
    activeGait = gait;
    if (!urgent) lastBoutGait = gait.name;
    deps.setFacing(plan.desiredFacing);

    const front = deps.frontVideo?.() ?? null;
    const canReuse =
      plan.seamlessLoop &&
      deps.currentAnim() === gait.name &&
      front !== null &&
      front.loop &&
      !front.paused &&
      (front.readyState === undefined || front.readyState >= 2);
    pending = { plan, anim: gait.name, waitingTurn: false, urgent };
    if (canReuse) {
      start(front);
      return;
    }
    deps.play(gait.name, false);
  };

  const runTick = (): void => {
    if (disposed) return;
    if (!canStart(false)) {
      chainLeft = 0;
      activeGait = null;
      if (config.enabled && !deps.isBlocked()) schedule(1500);
      return;
    }
    if (isBusyAnim()) {
      chainLeft = 0;
      activeGait = null;
      schedule(1500);
      return;
    }
    const gait = pickRoamBoutGait(deps.animations(), config.pace, activeGait, chainLeft, lastBoutGait);
    if (!gait) {
      chainLeft = 0;
      activeGait = null;
      return;
    }
    const c = deps.center();
    const m = deps.metrics();
    const vp = deps.viewport();
    const anims = deps.animations();
    const margin = Number(anims.moves?.default?.margin) || 24;
    const plan = planRoamTarget({
      cx: c.x,
      cy: c.y,
      W: vp.width,
      H: vp.height,
      halfW: m.halfW,
      halfH: m.halfH,
      sideAllow: m.sideAllow,
      margin,
      facing: deps.facing(),
      mode: config.mode,
      pace: config.pace,
      size: m.size,
      gait,
    });
    if (!plan) {
      chainLeft = 0;
      activeGait = null;
      schedule(2400);
      return;
    }
    if (chainLeft <= 0) {
      chainLeft = roamChainLength(config.pace);
    }
    launch(plan, gait, false);
  };

  const schedule = (delayMs?: number): void => {
    clearTimer();
    if (disposed || !config.enabled || deps.isBlocked()) return;
    const ms =
      typeof delayMs === 'number' && Number.isFinite(delayMs) ? Math.max(0, delayMs) : roamRestDelayMs(config.pace);
    timer = setTimeout(() => {
      timer = null;
      runTick();
    }, ms);
  };

  const ensureScheduled = (delayMs?: number): void => {
    if (timer !== null || active || pending !== null) return;
    if (disposed || !config.enabled || deps.isBlocked()) return;
    schedule(delayMs);
  };

  const startLoop = (): void => {
    if (disposed || !config.enabled || deps.isBlocked()) return;
    schedule(roamInitialDelayMs(config.pace));
  };

  const start = (el?: HTMLVideoElement | null): void => {
    if (pending === null || pending.waitingTurn || disposed) return;
    const req = pending;
    pending = null;
    const targetEl = el ?? deps.frontVideo?.() ?? null;
    if (deps.isBlocked()) {
      if (targetEl) targetEl.playbackRate = 1;
      chainLeft = 0;
      activeGait = null;
      return;
    }
    if (targetEl) {
      targetEl.style.transform = roamAnimShouldMirror(req.plan.desiredFacing, req.plan.nativeFacing)
        ? 'scaleX(-1)'
        : '';
      targetEl.playbackRate = req.plan.playbackRate;
    }
    active = true;
    activeUrgent = req.urgent;
    const own = ++token;
    const c0 = deps.center();
    const startX = c0.x;
    const startY = c0.y;
    const targetX = req.plan.targetX;
    const targetY = req.plan.targetY;
    const durationMs = Math.max(250, req.plan.durationMs);
    const startedAt = performance.now();
    let lastTs = startedAt;
    let activeElapsedMs = 0;
    lastCenter = { x: startX, y: startY };

    const step = (): void => {
      if (token !== own || !active || disposed) return;
      if (deps.isBlocked()) {
        stopMotion();
        return;
      }
      const now = performance.now();
      let u: number;
      if (req.plan.seamlessLoop || !targetEl || (req.plan.leadSec <= 0 && req.plan.tailSec <= 0)) {
        u = Math.min((now - startedAt) / durationMs, 1);
      } else {
        const dtMs = Math.min(Math.max(0, now - lastTs), 60);
        lastTs = now;
        const t = targetEl ? targetEl.currentTime || 0 : 0;
        const vidDur =
          targetEl && Number.isFinite(targetEl.duration) && targetEl.duration > 0 ? targetEl.duration : 7.92;
        const inWalkWindow = t >= req.plan.leadSec && t <= Math.max(req.plan.leadSec + 0.1, vidDur - req.plan.tailSec);
        if (inWalkWindow) activeElapsedMs += dtMs;
        u = Math.min(activeElapsedMs / durationMs, 1);
      }
      const eased = roamStepEase(u);
      const x = startX + (targetX - startX) * eased;
      const y = startY + (targetY - startY) * eased;
      lastCenter = { x, y };
      const m = deps.metrics();
      const vp = deps.viewport();
      const box = { x: x - m.halfW, y: y - m.halfH };
      const rootEl = deps.root();
      if (rootEl) {
        rootEl.style.left = box.x + 'px';
        rootEl.style.top = box.y + 'px';
        rootEl.style.right = 'auto';
        rootEl.style.bottom = 'auto';
      }
      deps.setBox(box);
      deps.commitLive?.({ rx: x / vp.width, ry: y / vp.height });
      if (u < 1) {
        frame = requestAnimationFrame(step);
        return;
      }
      frame = null;
      const wasUrgent = activeUrgent;
      active = false;
      activeUrgent = false;
      lastCenter = null;
      deps.commit({ rx: targetX / vp.width, ry: targetY / vp.height });
      chainLeft = Math.max(0, chainLeft - 1);
      if (!wasUrgent && chainLeft > 0 && config.enabled && !hovered && !deps.isBlocked()) {
        const pauseMs = roamLegPauseMs(config.pace);
        if (pauseMs > 32 && targetEl) targetEl.playbackRate = 1;
        schedule(pauseMs);
        return;
      }
      chainLeft = 0;
      activeGait = null;
      if (targetEl) targetEl.playbackRate = 1;
      const idle = deps.animations().idle;
      if (idle.length > 0) deps.play(pick(idle, deps.currentAnim()), true);
      schedule();
    };

    frame = requestAnimationFrame(step);
  };

  const onTurnEnded = (): boolean => {
    if (pending === null || !pending.waitingTurn) return false;
    const req = pending;
    if (disposed || !config.enabled || deps.isBlocked() || (!req.urgent && hovered)) {
      pending = null;
      return false;
    }
    req.waitingTurn = false;
    deps.setFacing(req.plan.desiredFacing);
    deps.play(req.anim, false);
    return true;
  };

  const pauseForHover = (): void => {
    if (activeUrgent || Boolean(pending?.urgent)) return;
    const wasMoving = active || pending !== null;
    clearTimer();
    if (!wasMoving) {
      chainLeft = 0;
      activeGait = null;
      return;
    }
    stopMotion();
    if (!deps.isBlocked()) {
      const idle = deps.animations().idle;
      if (idle.length > 0) deps.play(pick(idle, deps.currentAnim()), true);
    }
  };

  const onHoverChange = (nextHovered: boolean): void => {
    const prevHovered = hovered;
    hovered = nextHovered;
    if (disposed || !config.enabled) return;
    if (nextHovered) {
      if (!config.avoidCursor) pauseForHover();
      return;
    }
    if (prevHovered) ensureScheduled(900);
  };

  const onPointerMove = (clientX: number, clientY: number): void => {
    if (disposed || !config.enabled || !config.avoidCursor) return;
    if (activeUrgent || Boolean(pending?.urgent)) return;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const m = deps.metrics();
    const c = deps.center();
    const hitW = ((HIT_BOX.x1 - HIT_BOX.x0) / 640) * m.size;
    const hitH = ((HIT_BOX.y1 - HIT_BOX.y0) / 360) * m.halfH * 2;
    const triggerRadius = Math.max(hitW, hitH) * 0.65 + 28;
    const dist = Math.hypot(clientX - c.x, clientY - c.y);
    const now = Date.now();
    if (dist < triggerRadius && now - lastAvoidAt >= ROAM_AVOID_COOLDOWN_MS && canStart(true) && !isBusyAnim()) {
      const gait = pickRoamGait(deps.animations(), config.pace, true, null);
      if (gait) {
        const vp = deps.viewport();
        const anims = deps.animations();
        const margin = Number(anims.moves?.default?.margin) || 24;
        const plan = planAvoidCursorTarget({
          cx: c.x,
          cy: c.y,
          cursorX: clientX,
          cursorY: clientY,
          W: vp.width,
          H: vp.height,
          halfW: m.halfW,
          halfH: m.halfH,
          sideAllow: m.sideAllow,
          margin,
          facing: deps.facing(),
          mode: config.mode,
          pace: config.pace,
          size: m.size,
          gait,
        });
        if (plan) {
          lastAvoidAt = now;
          launch(plan, gait, true);
          return;
        }
      }
    }
    if (hovered) pauseForHover();
  };

  const applyConfig = (raw: unknown): void => {
    const prev = config;
    const next = normalizeRoamConfig(raw);
    config = next;
    const changed = prev.enabled !== next.enabled || prev.mode !== next.mode;
    if (!next.enabled) {
      const wasActive = active || pending !== null;
      clearTimer();
      stopMotion();
      if (wasActive && !deps.isBlocked()) {
        const idle = deps.animations().idle;
        if (idle.length > 0) deps.play(pick(idle, deps.currentAnim()), true);
      }
      return;
    }
    if (changed) {
      clearTimer();
      stopMotion();
      schedule(250);
    } else if (prev.pace !== next.pace) {
      clearTimer();
      chainLeft = 0;
      if (!active && pending === null) activeGait = null;
      ensureScheduled(250);
    }
  };

  const setRuntime = (patch: Partial<RoamConfig>): void => {
    applyConfig({ ...config, ...patch });
  };

  const dispose = (): void => {
    disposed = true;
    clearTimer();
    pending = null;
    token += 1;
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    const front = deps.frontVideo?.() ?? null;
    if (front) front.playbackRate = 1;
    active = false;
    activeUrgent = false;
    chainLeft = 0;
    activeGait = null;
    lastBoutGait = null;
    lastCenter = null;
  };

  return {
    applyConfig,
    clearTimer,
    dispose,
    ensureScheduled,
    getConfig: () => config,
    hasPending: () => pending !== null && !pending.waitingTurn,
    isActive: () => active,
    isBusyAnim,
    onHoverChange,
    onPointerMove,
    onTurnEnded,
    schedule,
    setMode: (mode: RoamMode) => setRuntime({ enabled: true, mode }),
    setRuntime,
    start,
    startLoop,
    stopMotion,
    toggleEnabled: () => setRuntime({ enabled: !config.enabled }),
  };
}
