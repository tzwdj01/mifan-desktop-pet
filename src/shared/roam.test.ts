import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { rectAtPoint } from './displays.ts';
import {
  DEFAULT_ROAM_CONFIG,
  normalizeRoamConfig,
  pickRoamAnimation,
  pickRoamBoutGait,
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

  test('pickRoamBoutGait：单次连走回合内严格锁定同一条步态，切换档位或配置移除后才重抽', () => {
    const first = pickRoamBoutGait(GAIT_ANIMS, 'normal', null, 0, null, () => 0.05);
    assert.ok(first !== null);
    assert.equal(first.name, '漫游-开心小跑');

    // 回合内剩余段数 > 0 时，无论 rng 如何波动都必须锁定复用同一条 activeGait，防止胖瘦轮廓交替
    for (const r of [0, 0.2, 0.55, 0.85, 0.99]) {
      const nextLeg = pickRoamBoutGait(GAIT_ANIMS, 'normal', first, 3, first.name, () => r);
      assert.equal(nextLeg?.name, first.name);
    }

    // 回合结束后（chainLeft = 0）开启新回合才允许按 lastGaitName 降重换步态
    const newBout = pickRoamBoutGait(GAIT_ANIMS, 'normal', null, 0, first.name, () => 0.9);
    assert.ok(newBout !== null);
    assert.equal(newBout.name, '漫游-小碎步');

    // 活跃度切档导致原步态不再匹配新档位时，自动切换到新档位合法步态
    const livelySprint = GAIT_ANIMS.moves.roam![3];
    const afterPaceSwitch = pickRoamBoutGait(GAIT_ANIMS, 'slow', livelySprint, 2, livelySprint.name, () => 0.1);
    assert.ok(afterPaceSwitch !== null);
    assert.ok(afterPaceSwitch.paces?.includes('slow'));
    assert.notEqual(afterPaceSwitch.name, livelySprint.name);

    // 未配 moves.roam 回退 moves.actions 时同样在单回合内锁定同一动作
    const fallbackFirst = pickRoamBoutGait(SAMPLE_ANIMS, 'normal', null, 0, null, () => 0.1);
    assert.ok(fallbackFirst !== null);
    const fallbackNext = pickRoamBoutGait(SAMPLE_ANIMS, 'normal', fallbackFirst, 2, fallbackFirst.name, () => 0.95);
    assert.equal(fallbackNext?.name, fallbackFirst.name);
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

describe('shared/roam —— 多显示器跨屏行走', () => {
  const macArea: Rect = { x: 0, y: 0, width: 1470, height: 869 };
  const macPanel: Rect = { x: 0, y: 0, width: 1470, height: 956 };
  const extArea: Rect = { x: 1470, y: 0, width: 1920, height: 1080 };
  const extPanel: Rect = { x: 1470, y: 0, width: 1920, height: 1080 };
  const dualBase = {
    W: 3390,
    H: 1080,
    halfW: 210,
    halfH: 118.125,
    sideAllow: 131.25,
    margin: 24,
    size: 420,
    areas: [macArea, extArea],
    panels: [macPanel, extPanel],
    gait: GAIT_ANIMS.moves.roam![2], // maxDist=480 默认区间
  };

  function assertSegmentInside(
    rects: Rect[],
    startX: number,
    startY: number,
    targetX: number,
    targetY: number,
    label: string,
    ts: readonly number[] = [0.25, 0.5, 0.75],
  ): void {
    for (const t of ts) {
      const px: number = startX + (targetX - startX) * t;
      const py: number = startY + (targetY - startY) * t;
      const inside: boolean = rectAtPoint(rects, px, py) !== null;
      assert.ok(inside, `${label} t=${t} (${px}, ${py}) 不得落入空洞`);
    }
  }

  test('靠近接壤屏缝时（full / edges / bottom）自然跨到相邻屏幕，不反弹也不出现超长瞬移', () => {
    for (const mode of ['full', 'edges', 'bottom'] as const) {
      const startY = mode === 'bottom' ? 720 : mode === 'edges' ? 140 : 480;
      const plan = planRoamTarget({
        ...dualBase,
        cx: 1320,
        cy: startY,
        facing: 'right',
        mode,
        pace: 'normal',
        rng: () => 0.35,
      });
      assert.ok(plan !== null, `${mode} 模式应规划出跨屏路线`);
      assert.ok(plan.targetX > 1470, `${mode} 模式靠近右侧屏缝应直接跨进副屏，实际 targetX=${plan.targetX}`);
      assert.equal(plan.desiredFacing, 'right');
      assert.ok(
        Math.abs(plan.targetX - plan.startX) <= 520 * 1.65,
        `${mode} 模式跨屏横向距离应保持自然步幅，实际 dx=${Math.abs(plan.targetX - plan.startX)}`,
      );
      assertSegmentInside(dualBase.panels, plan.startX, plan.startY, plan.targetX, plan.targetY, `${mode} 跨屏`);
    }
  });

  test('从副屏高分辨率底部向左走回主屏（含 Dock/高度落差）路线平稳且不落空洞', () => {
    const plan = planRoamTarget({
      ...dualBase,
      cx: 1650,
      cy: 930,
      facing: 'left',
      mode: 'bottom',
      pace: 'normal',
      rng: () => 0.35,
    });
    assert.ok(plan !== null);
    assert.ok(plan.targetX < 1470, `从副屏底部向左走应跨回左屏，实际 targetX=${plan.targetX}`);
    assert.equal(plan.desiredFacing, 'left');
    assertSegmentInside(
      dualBase.panels,
      plan.startX,
      plan.startY,
      plan.targetX,
      plan.targetY,
      '回走路径',
      [0.2, 0.4, 0.6, 0.8],
    );
  });

  test('屏幕间工作区存在 Dock 条带缺口但 panels 相邻时仍可顺畅跨屏', () => {
    const leftDockArea: Rect = { x: 0, y: 0, width: 1410, height: 900 };
    const leftFullPanel: Rect = { x: 0, y: 0, width: 1470, height: 900 };
    const rightArea: Rect = { x: 1470, y: 0, width: 1920, height: 900 };
    const plan = planRoamTarget({
      ...dualBase,
      areas: [leftDockArea, rightArea],
      panels: [leftFullPanel, rightArea],
      cx: 1260,
      cy: 450,
      facing: 'right',
      mode: 'full',
      pace: 'normal',
      rng: () => 0.25,
    });
    assert.ok(plan !== null);
    assert.ok(plan.targetX > 1470, `应越过右侧 Dock 面板条带走进邻屏，实际 targetX=${plan.targetX}`);
  });

  test('上下叠放的双屏（外接屏在上方）：斜向跨过上下接缝且路径全部落在面板内', () => {
    const topArea: Rect = { x: 0, y: 0, width: 1920, height: 1050 };
    const topPanel: Rect = { x: 0, y: 0, width: 1920, height: 1080 };
    const botArea: Rect = { x: 200, y: 1080, width: 1470, height: 869 };
    const botPanel: Rect = { x: 200, y: 1080, width: 1470, height: 956 };
    const plan = planRoamTarget({
      ...dualBase,
      W: 1920,
      H: 2036,
      areas: [topArea, botArea],
      panels: [topPanel, botPanel],
      cx: 850,
      cy: 1220,
      facing: 'right',
      mode: 'full',
      pace: 'normal',
      rng: () => 0.15, // < 0.42 选中垂直邻屏 topArea
    });
    assert.ok(plan !== null);
    assert.ok(plan.targetY < 1080, `应向上斜跨进上方屏幕，实际 targetY=${plan.targetY}`);
    assert.ok(Math.abs(plan.targetX - plan.startX) >= 40, '上下跨屏必须带横向步幅分量');
    assertSegmentInside([topPanel, botPanel], plan.startX, plan.startY, plan.targetX, plan.targetY, '垂直跨屏');
  });

  test('L 型多屏：斜向路径任意离散采样点均不得穿过凹角空洞', () => {
    const leftScreen: Rect = { x: 0, y: 0, width: 1200, height: 900 };
    const rightSmall: Rect = { x: 1200, y: 400, width: 800, height: 500 };
    const areas = [leftScreen, rightSmall];
    for (let i = 0; i < 30; i++) {
      const plan = planRoamTarget({
        W: 2000,
        H: 900,
        halfW: 210,
        halfH: 118.125,
        sideAllow: 131.25,
        margin: 24,
        size: 462,
        cx: 1080,
        cy: 160,
        facing: 'right',
        mode: 'full',
        pace: 'normal',
        areas,
        panels: areas,
        rng: () => (i * 0.17 + 0.05) % 1,
      });
      assert.ok(plan !== null);
      assertSegmentInside(areas, plan.startX, plan.startY, plan.targetX, plan.targetY, 'L 型屏中间点');
    }
  });

  test('planAvoidCursorTarget：被光标从背后追赶到屏缝时，直接跨进邻屏躲避而不反弹回光标', () => {
    const plan = planAvoidCursorTarget({
      ...dualBase,
      cx: 1330,
      cy: 500,
      cursorX: 1250,
      cursorY: 500,
      facing: 'right',
      mode: 'full',
      pace: 'normal',
      rng: () => 0.5,
    });
    assert.ok(plan !== null);
    assert.ok(plan.targetX > 1470, `光标在左、右侧有邻屏时应向右跨入副屏躲开，实际 targetX=${plan.targetX}`);
    assert.equal(plan.desiredFacing, 'right');
  });

  test('L 型不等高双屏：位于高屏上角或低屏底边时能主动收敛至接缝重叠带并顺利跨屏', () => {
    // 场景 1：左屏 2560x1440（较高），右屏 1470x956（底对齐 y=484..1440），宠物起点在左屏高区 cx=2380, cy=220
    const tallLeft: Rect = { x: 0, y: 0, width: 2560, height: 1440 };
    const lowRight: Rect = { x: 2560, y: 484, width: 1470, height: 956 };
    const areas = [tallLeft, lowRight];
    let cx = 2380;
    let cy = 220;
    let facing: 'left' | 'right' = 'right';
    let crossedRight = false;
    for (let step = 0; step < 12; step++) {
      const plan = planRoamTarget({
        W: 4030,
        H: 1440,
        halfW: 210,
        halfH: 118.125,
        sideAllow: 131.25,
        margin: 24,
        size: 420,
        cx,
        cy,
        facing,
        mode: 'full',
        pace: 'normal',
        areas,
        panels: areas,
        rng: () => 0.15,
      });
      assert.ok(plan !== null);
      assertSegmentInside(areas, plan.startX, plan.startY, plan.targetX, plan.targetY, 'L型上角跨屏');
      cx = plan.targetX;
      cy = plan.targetY;
      facing = plan.desiredFacing;
      if (cx > 2560) {
        crossedRight = true;
        break;
      }
    }
    assert.equal(crossedRight, true, '高屏非重叠区的宠物应在数步内下探对齐重叠带并跨入右侧矮屏');

    // 场景 2：bottom 模式下左屏底更低（y=0..1080），右屏底较高（y=0..800），宠物在左屏底部能爬升跨入右屏
    const leftDeep: Rect = { x: 0, y: 0, width: 1920, height: 1050 };
    const rightShallow: Rect = { x: 1920, y: 0, width: 1470, height: 800 };
    const bAreas = [leftDeep, rightShallow];
    let bx = 1750;
    let by = 900;
    let bFacing: 'left' | 'right' = 'right';
    let crossedShallow = false;
    for (let step = 0; step < 12; step++) {
      const plan = planRoamTarget({
        W: 3390,
        H: 1050,
        halfW: 210,
        halfH: 118.125,
        sideAllow: 131.25,
        margin: 24,
        size: 420,
        cx: bx,
        cy: by,
        facing: bFacing,
        mode: 'bottom',
        pace: 'normal',
        areas: bAreas,
        panels: bAreas,
        rng: () => 0.15,
      });
      assert.ok(plan !== null);
      assertSegmentInside(bAreas, plan.startX, plan.startY, plan.targetX, plan.targetY, 'bottom不等高跨屏');
      bx = plan.targetX;
      by = plan.targetY;
      bFacing = plan.desiredFacing;
      if (bx > 1920) {
        crossedShallow = true;
        break;
      }
    }
    assert.equal(crossedShallow, true, 'bottom 模式下较低屏幕底部的宠物应先升入共享带再跨进较高副屏');
  });

  test('pickRoamBoutGait：跨回合显著抑制同款步态连抽重复（纤瘦/胖胖交替自然轮换）', () => {
    let repeatCount = 0;
    const prev = '漫游-小碎步';
    for (let i = 0; i < 40; i++) {
      const picked = pickRoamBoutGait(GAIT_ANIMS, 'normal', null, 0, prev, () => (i + 0.5) / 40);
      if (picked?.name === prev) repeatCount += 1;
    }
    assert.ok(repeatCount <= 8, `2 个等权候选中重复抽取上一回合步态应大幅抑制（当前 ${repeatCount}/40）`);
  });
});
