/**
 * 全动作演示模式（Showcase）：按序轮播全部动作，支持气泡控制（上一支 / 暂停继续 / 下一支 / 停止）
 * 以及异常素材自动跳过、暂停漫游、自然播完收尾提示。
 *
 * PetSprite 由 sprite.js 定义，本文件只往原型上挂方法，须在 sprite/roam.js 之后加载。
 * 纯状态推进归 shared-core（S.*Showcase*）；本文件只维护桌面实例态、视频控播与气泡同步。
 * @module dsh-pet/runtime/electron-helper/sprite-showcase
 */
'use strict';

Object.assign(PetSprite.prototype, {
  /** 清理异常素材延迟跳过定时器。 */
  clearShowcaseSkipTimer() {
    if (this.showcaseSkipTimer !== null && this.showcaseSkipTimer !== undefined) {
      window.clearTimeout(this.showcaseSkipTimer);
      this.showcaseSkipTimer = null;
    }
  },

  /** 当前是否处于全动作演示模式。 */
  isShowcaseActive() {
    return Boolean(this.showcase && this.showcase.active);
  },

  /** 全动作演示当前是否处于暂停态。 */
  isShowcasePaused() {
    return Boolean(this.showcase && this.showcase.active && this.showcase.paused);
  },

  /** 启动全动作演示：睡着或被占用锁冻结时不打断。 */
  startShowcase() {
    if (this.frozen || this.sleeping) return false;
    const next = S.startShowcase(this.animations);
    if (!next.active) return false;
    this.clearShowcaseSkipTimer();
    this.stopThrow();
    this.stopDragFollow();
    this.stopMove();
    this.clearRoamTimer();
    if (this.facing !== 'left') this.facing = 'left';
    this.showcase = next;
    this.playShowcaseCurrent();
    return true;
  },

  /** 播放当前索引指向的动作，并重绘顶部进度气泡。 */
  playShowcaseCurrent() {
    const item = S.currentShowcaseItem(this.showcase);
    if (!item) {
      this.stopShowcase({ resume: true });
      return;
    }
    this.clearShowcaseSkipTimer();
    if (this.facing !== 'left') this.facing = 'left';
    this.renderBubble();
    this.playOnce(item.name);
  },

  /** 停止全动作演示；resume=true 时恢复工作状态动画或随机待机与漫游。 */
  stopShowcase(opts) {
    const resume = !opts || opts.resume !== false;
    const wasActive = this.isShowcaseActive();
    this.clearShowcaseSkipTimer();
    this.showcase = S.stopShowcase();
    if (!wasActive) return;
    this.renderBubble();
    if (resume && !this.frozen && !this.sleeping) {
      if (!this.resumeWorkStatusAnim() && this.animations.idle.length) {
        this.playOnce(S.pick(this.animations.idle, this.anim));
      }
      this.ensureRoamScheduled(1200);
    }
  },

  /** 菜单切换「演示全部动作 / 停止动作演示」。 */
  toggleShowcase() {
    if (this.isShowcaseActive()) {
      this.stopShowcase({ resume: true });
    } else {
      this.startShowcase();
    }
  },

  /** 切换暂停/继续：暂停时定格当前视频帧，继续时若本支已播完则立即推进到下一支。 */
  toggleShowcasePause() {
    if (!this.isShowcaseActive()) return;
    this.showcase = S.toggleShowcasePause(this.showcase);
    const el = this.front === 0 ? this.videoA : this.videoB;
    if (this.showcase.paused) {
      if (el) el.pause();
    } else if (el && el.ended) {
      this.handleShowcaseEnded();
      return;
    } else if (el) {
      el.play().catch(() => {});
    }
    this.renderBubble();
  },

  /** 手动切到上一支（-1）或下一支（+1）。 */
  stepShowcase(delta) {
    if (!this.isShowcaseActive()) return;
    const next = S.stepShowcase(this.showcase, delta);
    if (next.index === this.showcase.index && !this.showcase.paused) return;
    this.showcase = next;
    this.playShowcaseCurrent();
  },

  /**
   * 消费视频 ended / 素材跳过事件。
   * 返回 true 表示由演示模式接管（暂停中停留在末帧不推进；自然播完则收尾并弹完成提示）。
   */
  handleShowcaseEnded(opts) {
    if (!this.isShowcaseActive()) return false;
    if (this.showcase.paused) return true;
    const res = S.advanceShowcase(this.showcase, opts);
    this.showcase = res.state;
    if (res.done) {
      this.clearShowcaseSkipTimer();
      this.renderBubble();
      this.showWhisper(S.formatShowcaseDoneText(res.total, res.skipped), undefined, undefined, 5000, false);
      if (!this.frozen && !this.sleeping) {
        if (!this.resumeWorkStatusAnim() && this.animations.idle.length) {
          this.playOnce(S.pick(this.animations.idle, this.anim));
        }
        this.ensureRoamScheduled(1200);
      }
      return true;
    }
    this.playShowcaseCurrent();
    return true;
  },

  /** 演示过程中遇到缺失/损坏素材：150ms 后自动跳过并计入 skipped，绝不卡死队列。 */
  onShowcaseLoadError(animName) {
    if (!this.isShowcaseActive()) return;
    const item = S.currentShowcaseItem(this.showcase);
    if (!item || item.name !== animName) return;
    this.clearShowcaseSkipTimer();
    this.showcaseSkipTimer = window.setTimeout(() => {
      this.showcaseSkipTimer = null;
      this.handleShowcaseEnded({ skipped: true });
    }, 150);
  },
});
