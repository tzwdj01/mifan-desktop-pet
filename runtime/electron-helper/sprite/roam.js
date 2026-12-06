/**
 * 桌面端 2D 屏幕自由漫游驱动：全屏乱走 / 绕边巡游 / 底边散步、步态速率锁定（playbackRate + 匀速巡航）、
 * 多段连走不停顿、工作状态自动暂停与恢复、悬停停步 / 害羞躲鼠标。
 *
 * PetSprite 由 sprite.js 定义，本文件只往原型上挂方法，须在 sprite/motion.js 之后加载。
 * stopMove() 只调 stopRoamMotion()（不清 roamTimer），以便随机闲置动画结束调用 stopMove() 时
 * 不重置漫游倒计时；冻结/入睡/工作状态开始或右键关闭漫游时才调 clearRoamTimer()。
 * @module dsh-pet/runtime/electron-helper/sprite-roam
 */
'use strict';

Object.assign(PetSprite.prototype, {
  /** 当前是否处于进行中的任务工作状态（非终态：思考 / 执行 / 结果 / 等待确认）。 */
  isWorkActive() {
    return Boolean(
      this.pet &&
      this.pet.workStatusEnabled &&
      this.workState &&
      this.workState !== 'success' &&
      this.workState !== 'error',
    );
  },

  /** 当前是否正在播点击回应、拖拽挣扎或碎碎念动作：不抢正在演出的互动动画（排除与待机同名的余额占位）。 */
  isBusyAnim() {
    if (!this.anim) return false;
    if (Array.isArray(this.animations.idle) && this.animations.idle.includes(this.anim)) return false;
    const whisperPool =
      this.animations.events && Array.isArray(this.animations.events.whisper) ? this.animations.events.whisper : [];
    return Boolean(
      (Array.isArray(this.animations.clicks) && this.animations.clicks.includes(this.anim)) ||
      (Array.isArray(this.animations.drag) && this.animations.drag.includes(this.anim)) ||
      (whisperPool.length > 0 && S.poolIncludes(whisperPool, this.anim)),
    );
  },

  /** 此刻是否允许发起一段新的漫游（或接续连走）。 */
  canRoamNow(opts) {
    if (!this.roam || this.roam.enabled !== true) return false;
    if (this.pet && this.pet.fixedEnabled) return false;
    if (this.frozen || this.sleeping || this.isWorkActive()) return false;
    if (typeof this.isShowcaseActive === 'function' && this.isShowcaseActive()) return false;
    if (this.dragState.active || this.throwRef !== null || this.posFollow !== null) return false;
    if (this.menuOpen || this.chatOpen || this.todoOpen) return false;
    if (!(opts && opts.ignoreHover) && this.hoverBody) return false;
    if (this.playback) return false;
    if (
      this.roamActive ||
      (!(opts && opts.allowPending) && this.pendingRoam) ||
      this.moveRef !== null ||
      this.pendingMove
    ) {
      return false;
    }
    return S.resolveRoamGaits(this.animations).length > 0;
  },

  /** 取消下一次漫游的等待计时器（工作状态、睡觉、冻结、关闭漫游或右键回家时调用）。 */
  clearRoamTimer() {
    if (this.roamTimer !== null) {
      window.clearTimeout(this.roamTimer);
      this.roamTimer = null;
    }
  },

  /**
   * 立即停下正在进行的 2D 漫游与连走链，恢复视频正常 1.0x 倍速并把当前像素坐标落进 customPos，
   * 避免下次 position() 拉回旧落点。故意不清除 roamTimer。
   */
  stopRoamMotion() {
    this.pendingRoam = null;
    this.roamToken++;
    if (this.roamRef !== null) {
      cancelAnimationFrame(this.roamRef);
      this.roamRef = null;
    }
    const front = this.front === 0 ? this.videoA : this.videoB;
    if (front) front.playbackRate = 1;
    if (this.roamActive && this.pos && VIEW.w > 0 && VIEW.h > 0) {
      this.customPos = {
        rx: (this.pos.x + this.halfW) / VIEW.w,
        ry: (this.pos.y + this.halfH) / VIEW.h,
      };
    }
    this.roamActive = false;
    this.roamUrgent = false;
    this.roamChainLeft = 0;
    this.roamActiveGait = null;
  },

  /** 安排一次漫游倒计时（已有计时器则重置为新间隔）。 */
  scheduleRoam(delayMs) {
    this.clearRoamTimer();
    if (!this.roam || !this.roam.enabled || (this.pet && this.pet.fixedEnabled)) return;
    if (this.frozen || this.sleeping || this.isWorkActive()) return;
    if (typeof this.isShowcaseActive === 'function' && this.isShowcaseActive()) return;
    const ms =
      typeof delayMs === 'number' && Number.isFinite(delayMs)
        ? Math.max(0, delayMs)
        : S.roamRestDelayMs(this.roam.pace);
    this.roamTimer = window.setTimeout(() => {
      this.roamTimer = null;
      this.runRoamTick();
    }, ms);
  },

  /** 若当前既没在走也没有排队的漫游倒计时，则补挂一次（用于工作结束 / 解冻 / 松手 / 关菜单后恢复）。 */
  ensureRoamScheduled(delayMs) {
    if (this.roamTimer !== null || this.roamActive || this.pendingRoam) return;
    if (!this.roam || !this.roam.enabled || (this.pet && this.pet.fixedEnabled)) return;
    if (this.frozen || this.sleeping || this.isWorkActive()) return;
    if (typeof this.isShowcaseActive === 'function' && this.isShowcaseActive()) return;
    this.scheduleRoam(delayMs);
  },

  /** 启动后首次挂起漫游循环。 */
  startRoamLoop() {
    if (!this.roam || !this.roam.enabled || (this.pet && this.pet.fixedEnabled)) return;
    this.scheduleRoam(S.roamInitialDelayMs(this.roam.pace));
  },

  /** 解析当前漫游允许活动的工作区与完整面板列表（confineToScreen 开启时只取当前所在屏）。 */
  roamSpace(cx, cy) {
    if (!this.confineToScreen) return { areas: AREAS, panels: PANELS };
    const hitIdx = S.indexAtPoint(AREAS, cx, cy);
    const roamIdx = hitIdx >= 0 ? hitIdx : S.nearestIndex(AREAS, cx, cy);
    return {
      areas: roamIdx >= 0 && AREAS[roamIdx] ? [AREAS[roamIdx]] : AREAS,
      panels: roamIdx >= 0 && PANELS[roamIdx] ? [PANELS[roamIdx]] : PANELS,
    };
  },

  /** 倒计时到点：先挑步态再按真实步速规划 2D 路线，并保持多段连走。 */
  runRoamTick() {
    if (!this.canRoamNow()) {
      this.roamChainLeft = 0;
      this.roamActiveGait = null;
      if (
        this.roam &&
        this.roam.enabled &&
        !(this.pet && this.pet.fixedEnabled) &&
        !this.sleeping &&
        !this.frozen &&
        !this.isWorkActive()
      ) {
        this.scheduleRoam(1500);
      }
      return;
    }
    if (this.isBusyAnim()) {
      this.roamChainLeft = 0;
      this.roamActiveGait = null;
      this.scheduleRoam(1500);
      return;
    }
    const gait = S.pickRoamBoutGait(
      this.animations,
      this.roam.pace,
      this.roamActiveGait,
      this.roamChainLeft,
      this.roamLastGait || null,
    );
    if (!gait) {
      this.roamChainLeft = 0;
      this.roamActiveGait = null;
      return;
    }
    const cx = this.currentCenterX();
    const cy = this.currentCenterY();
    const space = this.roamSpace(cx, cy);
    const margin = (this.animations.moves.default && this.animations.moves.default.margin) || 24;
    const plan = S.planRoamTarget({
      cx,
      cy,
      W: VIEW.w,
      H: VIEW.h,
      halfW: this.halfW,
      halfH: this.halfH,
      sideAllow: this.sideAllow,
      margin,
      facing: this.facing,
      mode: this.roam.mode,
      pace: this.roam.pace,
      size: this.size,
      areas: space.areas,
      panels: space.panels,
      gait,
    });
    if (!plan) {
      this.roamChainLeft = 0;
      this.roamActiveGait = null;
      this.scheduleRoam(2400);
      return;
    }
    if (this.roamChainLeft <= 0) {
      this.roamChainLeft = S.roamChainLength(this.roam.pace);
    }
    this.launchRoamPlan(plan, gait, false);
  },

  /** 执行一段已规划好的 2D 路线：即时对齐目标朝向，若同款无缝步态正在播则零闪烁续跑。 */
  launchRoamPlan(plan, gaitOrAnim, urgent) {
    const anim = typeof gaitOrAnim === 'string' ? gaitOrAnim : gaitOrAnim.name;
    const gait = typeof gaitOrAnim === 'string' ? { name: anim, speedPxPerSec: plan.speedPxPerSec } : gaitOrAnim;
    const preservedChain = urgent ? 0 : this.roamChainLeft;
    this.clearRoamTimer();
    this.stopRoamMotion();
    this.roamChainLeft = preservedChain > 0 ? preservedChain : urgent ? 0 : S.roamChainLength(this.roam.pace);
    this.roamActiveGait = gait;
    if (!urgent) this.roamLastGait = gait.name;
    this.facing = plan.desiredFacing;
    if (!urgent && (preservedChain === 0 || AREAS.length > 1)) {
      console.log(
        '[dsh-pet] roam pet=' +
          this.pet.id +
          ' gait=' +
          anim +
          ' facing=' +
          plan.desiredFacing +
          ' areas=' +
          AREAS.length +
          ' confine=' +
          Boolean(this.confineToScreen) +
          ' leg=' +
          Math.round(plan.startX) +
          ',' +
          Math.round(plan.startY) +
          '->' +
          Math.round(plan.targetX) +
          ',' +
          Math.round(plan.targetY),
      );
    }

    const front = this.front === 0 ? this.videoA : this.videoB;
    const canReusePlaying =
      plan.seamlessLoop &&
      this.anim === anim &&
      !this.pending &&
      front &&
      front.loop &&
      !front.paused &&
      front.readyState >= 2;
    this.pendingRoam = { plan, anim, waitingTurn: false, urgent: Boolean(urgent) };
    if (canReusePlaying) {
      this.startRoamDrive(front);
      return;
    }
    this.switchTo(anim, false);
  },

  /** 转向收尾接续走路保留兼容入口。 */
  beginRoamLeg() {
    const req = this.pendingRoam;
    if (!req || !req.waitingTurn) return false;
    if (!this.canRoamNow({ ignoreHover: req.urgent, allowPending: true })) {
      this.pendingRoam = null;
      return false;
    }
    req.waitingTurn = false;
    this.facing = req.plan.desiredFacing;
    this.switchTo(req.anim, false);
    return true;
  },

  /** 走路视频首帧就位（或复用在播无缝循环）：按步态速率与原生朝向镜像同步 2D 位移，段末自动连走。 */
  startRoamDrive(elOverride) {
    const req = this.pendingRoam;
    if (!req || req.waitingTurn) return;
    this.pendingRoam = null;
    const front = elOverride || (this.front === 0 ? this.videoA : this.videoB);
    if (this.dragState.active || this.frozen || this.sleeping || this.isWorkActive()) {
      if (front) front.playbackRate = 1;
      this.roamChainLeft = 0;
      this.roamActiveGait = null;
      return;
    }
    if (front) {
      front.style.transform = S.roamAnimShouldMirror(req.plan.desiredFacing, req.plan.nativeFacing) ? 'scaleX(-1)' : '';
      front.playbackRate = req.plan.playbackRate;
    }
    this.roamActive = true;
    this.roamUrgent = Boolean(req.urgent);
    const token = ++this.roamToken;
    const startX = this.currentCenterX();
    const startY = this.currentCenterY();
    const targetX = req.plan.targetX;
    const targetY = req.plan.targetY;
    const durationMs = Math.max(250, req.plan.durationMs);
    const startedAt = performance.now();
    let lastTs = startedAt;
    let activeElapsedMs = 0;

    const step = () => {
      if (this.roamToken !== token || !this.roamActive) return;
      if (this.dragState.active || this.frozen || this.sleeping || this.isWorkActive()) {
        this.stopRoamMotion();
        return;
      }
      const now = performance.now();
      let u;
      if (req.plan.seamlessLoop || !front || (req.plan.leadSec <= 0 && req.plan.tailSec <= 0)) {
        u = Math.min((now - startedAt) / durationMs, 1);
      } else {
        // 非无缝动作兜底：坐姿起收阶段（leadSec / tailSec）锁定位移速率为 0，绝不原地滑步
        const dtMs = Math.min(Math.max(0, now - lastTs), 60);
        lastTs = now;
        const t = front ? front.currentTime || 0 : 0;
        const vidDur = front && Number.isFinite(front.duration) && front.duration > 0 ? front.duration : 7.92;
        const inWalkWindow = t >= req.plan.leadSec && t <= Math.max(req.plan.leadSec + 0.1, vidDur - req.plan.tailSec);
        if (inWalkWindow) activeElapsedMs += dtMs;
        u = Math.min(activeElapsedMs / durationMs, 1);
      }
      const eased = S.roamStepEase(u);
      const x = startX + (targetX - startX) * eased;
      const y = startY + (targetY - startY) * eased;
      this.sendBounds(x - this.halfW, y - this.halfH);
      if (u < 1) {
        this.roamRef = requestAnimationFrame(step);
        return;
      }
      this.roamRef = null;
      const wasUrgent = this.roamUrgent;
      this.roamActive = false;
      this.roamUrgent = false;
      this.customPos = {
        rx: (this.pos.x + this.halfW) / VIEW.w,
        ry: (this.pos.y + this.halfH) / VIEW.h,
      };
      this.roamChainLeft = Math.max(0, this.roamChainLeft - 1);
      if (
        !wasUrgent &&
        this.roamChainLeft > 0 &&
        this.roam &&
        this.roam.enabled &&
        !(this.pet && this.pet.fixedEnabled) &&
        !this.hoverBody &&
        !this.isWorkActive()
      ) {
        const pauseMs = S.roamLegPauseMs(this.roam.pace);
        if (pauseMs > 32 && front) front.playbackRate = 1;
        this.scheduleRoam(pauseMs);
        return;
      }
      this.roamChainLeft = 0;
      this.roamActiveGait = null;
      if (front) front.playbackRate = 1;
      if (Array.isArray(this.animations.idle) && this.animations.idle.length > 0) {
        this.playOnce(S.pick(this.animations.idle, this.anim));
      } else {
        this.playIdle();
      }
      this.scheduleRoam();
    };

    this.roamRef = requestAnimationFrame(step);
  },

  /** 鼠标悬停在米饭身上时温柔停步（方便点击/摸摸/右键），若正循环走路则切回待机。 */
  pauseRoamForHover() {
    if (this.roamUrgent || (this.pendingRoam && this.pendingRoam.urgent)) return;
    const wasMoving = this.roamActive || Boolean(this.pendingRoam);
    this.clearRoamTimer();
    if (!wasMoving) {
      this.roamChainLeft = 0;
      this.roamActiveGait = null;
      return;
    }
    this.stopRoamMotion();
    if (
      !this.sleeping &&
      !this.frozen &&
      !this.isWorkActive() &&
      Array.isArray(this.animations.idle) &&
      this.animations.idle.length > 0
    ) {
      this.playOnce(S.pick(this.animations.idle, this.anim));
    }
  },

  /** 鼠标离开本体命中区后较快重新恢复漫游。 */
  onHoverLeaveForRoam() {
    if (this.roam && this.roam.enabled) {
      this.ensureRoamScheduled(900);
    }
  },

  /** 鼠标移动联动：默认悬停自动停步；若开启「害羞躲鼠标」且不在冷却中则选快速步态小跑躲开。 */
  onRoamPointerMove(cursorX, cursorY, inBody, wasHover) {
    if (!this.roam || !this.roam.enabled || (this.pet && this.pet.fixedEnabled)) return;
    if (this.roamUrgent || (this.pendingRoam && this.pendingRoam.urgent)) return;
    if (this.roam.avoidCursor && Number.isFinite(cursorX) && Number.isFinite(cursorY)) {
      const r = this.hitRect;
      const bcx = this.pos.x + r.x + r.w / 2;
      const bcy = this.pos.y + r.y + r.h / 2;
      const triggerRadius = Math.max(r.w, r.h) * 0.65 + 28;
      const dist = Math.hypot(cursorX - bcx, cursorY - bcy);
      const now = Date.now();
      if (
        dist < triggerRadius &&
        now - this.lastCursorAvoidAt >= S.ROAM_AVOID_COOLDOWN_MS &&
        this.canRoamNow({ ignoreHover: true }) &&
        !this.isBusyAnim()
      ) {
        const gait = S.pickRoamGait(this.animations, this.roam.pace, true, null);
        if (gait) {
          const cx = this.currentCenterX();
          const cy = this.currentCenterY();
          const space = this.roamSpace(cx, cy);
          const margin = (this.animations.moves.default && this.animations.moves.default.margin) || 24;
          const plan = S.planAvoidCursorTarget({
            cx,
            cy,
            cursorX,
            cursorY,
            W: VIEW.w,
            H: VIEW.h,
            halfW: this.halfW,
            halfH: this.halfH,
            sideAllow: this.sideAllow,
            margin,
            facing: this.facing,
            mode: this.roam.mode,
            pace: this.roam.pace,
            size: this.size,
            areas: space.areas,
            panels: space.panels,
            gait,
          });
          if (plan) {
            this.lastCursorAvoidAt = now;
            this.launchRoamPlan(plan, gait, true);
            return;
          }
        }
      }
      // 冷却期内鼠标落到身体上同样暂时停步，保证用户随时能点中或右键
    }
    if (inBody) {
      if (!wasHover || this.roamActive || this.pendingRoam) this.pauseRoamForHover();
    } else if (wasHover) {
      this.onHoverLeaveForRoam();
    }
  },

  /** 热刷新应用来自 /config 的漫游配置，无需重启窗口。 */
  applyRoamConfig(nextRoam) {
    const prev = this.roam || S.DEFAULT_ROAM_CONFIG;
    const next = S.normalizeRoamConfig(nextRoam);
    this.roam = next;
    const changedModeOrEnable = prev.enabled !== next.enabled || prev.mode !== next.mode;
    if (!next.enabled) {
      const wasActive = this.roamActive || Boolean(this.pendingRoam);
      this.clearRoamTimer();
      this.stopRoamMotion();
      if (
        wasActive &&
        !this.sleeping &&
        !this.frozen &&
        !this.isWorkActive() &&
        Array.isArray(this.animations.idle) &&
        this.animations.idle.length > 0
      ) {
        this.playOnce(S.pick(this.animations.idle, this.anim));
      }
      return;
    }
    if (changedModeOrEnable) {
      this.clearRoamTimer();
      this.stopRoamMotion();
      this.scheduleRoam(250);
    } else if (prev.pace !== next.pace) {
      this.clearRoamTimer();
      this.roamChainLeft = 0;
      if (!this.roamActive && !this.pendingRoam) this.roamActiveGait = null;
      this.ensureRoamScheduled(250);
    }
  },

  /** 右键菜单快捷开关/切换模式（仅更新当前运行态，瞬间生效且不重载窗口）。 */
  setRoamRuntime(patch) {
    const next = Object.assign({}, this.roam || S.DEFAULT_ROAM_CONFIG, patch || {});
    this.applyRoamConfig(next);
  },
});
