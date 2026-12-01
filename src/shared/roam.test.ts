import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_ROAM_CONFIG,
  normalizeRoamConfig,
  pickRoamAnimation,
  pickRoamGait,
  planAvoidCursorTarget,
  planRoamTarget,
  resolveRoamGaits,
  roamAnimShouldMirror,
  roamChainLength,
  roamLegPauseMs,
  roamStepEase,
} from './roam.ts';
import type { Animations, Rect, RoamGait } from './types.ts';

const SAMPLE_ANIMS: Animations = {
  idle: ['待机呼吸'],
  turn: ['东张西望转向'],
  drag: ['悬空挣扎'],
  clicks: ['点击-蹭蹭开心'],
  moves: {
    default: { minDist: 45, maxDist: 150, margin: 24, leadSec: 1.1, tailSec: 2.8 },
    actions: [
      { name: '懒洋洋匍匐挪动', params: { maxDist: 110 } },
      { name: '慢吞吞挪步', params: { maxDist: 150 } },
      { name: '小碎步急走', params: { maxDist: 260 } },
    ],
  },
  categories: [],
  events: { balance: ['待机呼吸'] },
  baifan: ['干饭-开心小跑', '干饭-侧身急躁跑', '期待', '吃碗', '吃饭团'],
};

const GAIT_ANIMS: Animations = {
  ...SAMPLE_ANIMS,
  moves: {
    ...SAMPLE_ANIMS.moves,
    roam: [
      {
        name: '漫游-匍匐挪动',
        speedPxPerSec: 52,
        seamlessLoop: true,
        nativeFacing: 'left',
        paces: ['slow'],
        weight: 20,
      },
      {
        name: '漫游-开心小跑',
        speedPxPerSec: 76,
        seamlessLoop: true,
        nativeFacing: 'left',
        paces: ['slow', 'normal'],
        weight: 35,
      },
      {
        name: '漫游-小碎步',
        speedPxPerSec: 136,
        seamlessLoop: true,
        nativeFacing: 'left',
        paces: ['normal', 'lively'],
        weight: 35,
      },
      {
        name: '漫游-急躁冲刺',
        speedPxPerSec: 226,
        seamlessLoop: true,
        nativeFacing: 'right',
        paces: ['lively'],
        weight: 25,
      },
    ],
  },
};

describe('shared/roam —— 配置归一、步态挑选与节奏曲线', () => {
  test('normalizeRoamConfig：缺失或非法字段回落到默认', () => {
    assert.deepEqual(normalizeRoamConfig(undefined), DEFAULT_ROAM_CONFIG);
    assert.deepEqual(normalizeRoamConfig(null), DEFAULT_ROAM_CONFIG);
    assert.deepEqual(normalizeRoamConfig({ enabled: false, mode: 'edges', pace: 'lively', avoidCursor: true }), {
      enabled: false,
      mode: 'edges',
      pace: 'lively',
      avoidCursor: true,
    });
    assert.deepEqual(
      normalizeRoamConfig({ enabled: 'yes', mode: 'space', pace: 'turbo', avoidCursor: 1 }),
      DEFAULT_ROAM_CONFIG,
    );
  });

  test('roamAnimShouldMirror：按期望移动方向与素材原生朝向准确判定镜像', () => {
    assert.equal(roamAnimShouldMirror('left', 'left'), false);
    assert.equal(roamAnimShouldMirror('right', 'left'), true);
    assert.equal(roamAnimShouldMirror('right', 'right'), false);
    assert.equal(roamAnimShouldMirror('left', 'right'), true);
  });

  test('roamStepEase：端点固定在 0 与 1 且主体近匀速巡航（杜绝启停滑步）', () => {
    assert.equal(roamStepEase(-0.2), 0);
    assert.equal(roamStepEase(0), 0);
    assert.equal(roamStepEase(1), 1);
    assert.equal(roamStepEase(1.5), 1);
    assert.ok(roamStepEase(0.25) < roamStepEase(0.5));
    assert.ok(roamStepEase(0.5) < roamStepEase(0.75));
    // 中段斜率接近 1（误差不超过 6%），保持脚步与窗口移速严格同步
    const midSlope = (roamStepEase(0.6) - roamStepEase(0.4)) / 0.2;
    assert.ok(midSlope >= 0.98 && midSlope <= 1.1, `midSlope=${midSlope}`);
  });

  test('roamChainLength / roamLegPauseMs：活泼度越高连走段越长、段间停顿越短', () => {
    assert.ok(roamChainLength('slow', () => 0.5) >= 2);
    assert.ok(roamChainLength('normal', () => 0.5) >= 3);
    assert.ok(roamChainLength('lively', () => 0.5) >= 6);
    assert.ok(roamLegPauseMs('lively', () => 0.5) <= roamLegPauseMs('slow', () => 0.5));
  });

  test('pickRoamAnimation / pickRoamGait：无 moves 返回 null，配置 moves.roam 时按步态与节奏筛选', () => {
    const noMoves: Animations = { ...SAMPLE_ANIMS, moves: { default: {}, actions: [] } };
    assert.equal(pickRoamAnimation(noMoves, 200, 'normal'), null);
    assert.equal(pickRoamGait(noMoves, 'normal'), null);

    // 未配 moves.roam 时沿用旧动作回退契约
    assert.equal(
      pickRoamAnimation(SAMPLE_ANIMS, 200, 'normal', true, () => 0.1),
      '干饭-开心小跑',
    );
    assert.equal(
      pickRoamAnimation(SAMPLE_ANIMS, 200, 'normal', true, () => 0.9),
      '小碎步急走',
    );

    const withoutBaifan: Animations = { ...SAMPLE_ANIMS, baifan: undefined };
    assert.equal(
      pickRoamAnimation(withoutBaifan, 200, 'slow', false, () => 0.0),
      '懒洋洋匍匐挪动',
    );

    // 配了 moves.roam 时优先走步态池
    const gaits = resolveRoamGaits(GAIT_ANIMS);
    assert.equal(gaits.length, 4);
    assert.equal(gaits[0].seamlessLoop, true);
    const slowPick = pickRoamGait(GAIT_ANIMS, 'slow', false, null, () => 0.1);
    assert.ok(slowPick && slowPick.paces?.includes('slow'));
    const urgentPick = pickRoamGait(GAIT_ANIMS, 'slow', true, null, () => 0.1);
    assert.ok(urgentPick && urgentPick.speedPxPerSec >= 136, '紧急躲避应挑选高速度步态');
  });
});

describe('shared/roam —— 2D 路线规划与步速同步', () => {
  const base = {
    W: 1920,
    H: 1080,
    halfW: 210,
    halfH: 118.125,
    sideAllow: 131.25,
    margin: 24,
    size: 462,
  };

  test('传入 gait 后 durationMs 与 gait.speedPxPerSec * playbackRate 严格一致，拒绝慢动配快脚或快跑慢漂', () => {
    const sprintGait: RoamGait = {
      name: '漫游-急躁冲刺',
      speedPxPerSec: 226,
      seamlessLoop: true,
      nativeFacing: 'right',
      minDist: 280,
      maxDist: 560,
    };
    const plan = planRoamTarget({
      ...base,
      cx: 600,
      cy: 540,
      facing: 'left',
      mode: 'full',
      pace: 'lively',
      gait: sprintGait,
      playbackRate: 1.05,
      rng: () => 0.5,
    });
    assert.ok(plan !== null);
    assert.equal(plan.seamlessLoop, true);
    assert.equal(plan.nativeFacing, 'right');
    assert.equal(plan.playbackRate, 1.05);
    const expectedSpeed = 226 * 1.05;
    assert.ok(Math.abs(plan.speedPxPerSec - expectedSpeed) < 0.01);
    const expectedDur = Math.round((plan.distance / expectedSpeed) * 1000);
    assert.ok(Math.abs(plan.durationMs - expectedDur) <= 2, `dur=${plan.durationMs} vs expected=${expectedDur}`);
  });

  test('full 模式：落点留在可行区内，且遵守更平缓斜坡（<= 0.45）', () => {
    let seed = 1;
    const rng = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 30; i++) {
      const plan = planRoamTarget({
        ...base,
        cx: 960,
        cy: 540,
        facing: 'right',
        mode: 'full',
        pace: 'normal',
        rng,
      });
      assert.ok(plan !== null);
      assert.ok(plan.distance >= 20);
      const dx = Math.abs(plan.targetX - plan.startX);
      const dy = Math.abs(plan.targetY - plan.startY);
      assert.ok(dy <= Math.max(24, dx * 0.45) + 1e-6, `竖直位移比例过大 dx=${dx} dy=${dy}`);
      assert.ok(plan.targetX >= 100 && plan.targetX <= 1820);
      assert.ok(plan.targetY >= 80 && plan.targetY <= 980);
    }
  });

  test('近右侧边缘时自动向左侧规划并切换朝向 left', () => {
    const plan = planRoamTarget({
      ...base,
      cx: 1790,
      cy: 600,
      facing: 'right',
      mode: 'full',
      pace: 'normal',
      rng: () => 0.4,
    });
    assert.ok(plan !== null);
    assert.ok(plan.targetX < plan.startX, '贴右边时应往左回走');
    assert.equal(plan.desiredFacing, 'left');
  });

  test('edges 模式：目标落在屏幕边缘巡游带且带足够横向分量（避免电梯式竖直漂浮）', () => {
    let seed = 7;
    const rng = () => {
      seed = (seed * 48271) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 20; i++) {
      const plan = planRoamTarget({
        ...base,
        cx: 1750,
        cy: 500,
        facing: 'left',
        mode: 'edges',
        pace: 'lively',
        rng,
      });
      assert.ok(plan !== null);
      const nearHorizEdge = plan.targetX <= 540 || plan.targetX >= 1380;
      const nearVertEdge = plan.targetY <= 300 || plan.targetY >= 780;
      assert.ok(nearHorizEdge || nearVertEdge, `edges 落点应靠近边缘 (${plan.targetX}, ${plan.targetY})`);
      const dx = Math.abs(plan.targetX - plan.startX);
      const dy = Math.abs(plan.targetY - plan.startY);
      assert.ok(dx >= 40 || dy <= 24, `边缘移动需带横向步伐分量 dx=${dx} dy=${dy}`);
    }
  });

  test('bottom 模式：从高处斜向走到任务栏底边，底边散步时留在底带', () => {
    const descend = planRoamTarget({
      ...base,
      cx: 960,
      cy: 220,
      facing: 'right',
      mode: 'bottom',
      pace: 'normal',
      rng: () => 0.5,
    });
    assert.ok(descend !== null);
    assert.ok(descend.targetY > descend.startY, '高处进入 bottom 模式应向下走');

    const stroll = planRoamTarget({
      ...base,
      cx: 960,
      cy: 930,
      facing: 'left',
      mode: 'bottom',
      pace: 'slow',
      rng: () => 0.5,
    });
    assert.ok(stroll !== null);
    assert.ok(stroll.targetY >= 900 && stroll.targetY <= 950, `底边模式 y=${stroll.targetY} 应贴近底带`);
  });

  test('多屏凹字型区域：不穿过屏间空洞', () => {
    const leftScreen: Rect = { x: 0, y: 0, width: 1200, height: 900 };
    const rightSmall: Rect = { x: 1200, y: 400, width: 800, height: 500 };
    const areas = [leftScreen, rightSmall];
    for (let i = 0; i < 20; i++) {
      const plan = planRoamTarget({
        ...base,
        W: 2000,
        H: 900,
        cx: 1100,
        cy: 150,
        facing: 'right',
        mode: 'full',
        pace: 'normal',
        areas,
      });
      assert.ok(plan !== null);
      if (plan.targetX > 1200) {
        assert.ok(plan.targetY >= 400, '右屏 y < 400 为空洞，不得落入');
      }
    }
  });

  test('planAvoidCursorTarget：远离光标且留在屏幕边界内', () => {
    const escapeRight = planAvoidCursorTarget({
      ...base,
      cx: 960,
      cy: 540,
      cursorX: 900,
      cursorY: 540,
      facing: 'left',
      mode: 'full',
      pace: 'normal',
      rng: () => 0.5,
    });
    assert.ok(escapeRight !== null);
    assert.ok(escapeRight.targetX > 960, '光标在左侧时应往右侧躲开');
    assert.equal(escapeRight.desiredFacing, 'right');

    const escapeFlip = planAvoidCursorTarget({
      ...base,
      cx: 1790,
      cy: 540,
      cursorX: 1720,
      cursorY: 540,
      facing: 'right',
      mode: 'full',
      pace: 'normal',
      rng: () => 0.5,
    });
    assert.ok(escapeFlip !== null);
    assert.ok(escapeFlip.targetX < 1790, '右侧空间不足时应翻转往左躲');
  });
});
