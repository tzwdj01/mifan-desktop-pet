import { describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';

import { createRoam, type RoamDeps } from './roam.ts';
import type { Animations } from '../../../shared/types.ts';

const ANIMS: Animations = {
  idle: ['待机呼吸'],
  turn: ['东张西望转向'],
  drag: ['悬空挣扎'],
  clicks: ['点击-蹭蹭开心'],
  moves: {
    default: { minDist: 45, maxDist: 150, margin: 24, leadSec: 1.1, tailSec: 2.8 },
    actions: [{ name: '小碎步急走', params: { maxDist: 260 } }],
  },
  categories: [],
  events: {
    balance: ['待机呼吸'],
    workStatus: ['东张西望转向', '踩键盘捣乱', '舔毛洗脸', '揣手手发呆', '点击-蹭蹭开心', '点击-吓一跳炸毛'],
  },
};

const GAIT_ANIMS: Animations = {
  ...ANIMS,
  moves: {
    ...ANIMS.moves,
    roam: [{ name: '漫游-小碎步', speedPxPerSec: 136, seamlessLoop: true, nativeFacing: 'left', paces: ['normal'] }],
  },
};

const MULTI_GAIT_ANIMS: Animations = {
  ...ANIMS,
  moves: {
    ...ANIMS.moves,
    roam: [
      {
        name: '漫游-悠闲猫步',
        speedPxPerSec: 68,
        seamlessLoop: true,
        nativeFacing: 'left',
        paces: ['slow', 'normal'],
        weight: 36,
      },
      {
        name: '漫游-小碎步',
        speedPxPerSec: 136,
        seamlessLoop: true,
        nativeFacing: 'left',
        paces: ['normal', 'lively'],
        weight: 34,
      },
      {
        name: '漫游-开心小跑',
        speedPxPerSec: 76,
        seamlessLoop: true,
        nativeFacing: 'left',
        paces: ['slow', 'normal', 'lively'],
        weight: 28,
      },
      {
        name: '漫游-急躁冲刺',
        speedPxPerSec: 226,
        seamlessLoop: true,
        nativeFacing: 'left',
        paces: ['lively'],
        weight: 20,
      },
    ],
  },
};

function withFakeRuntime(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const prevPerfNow = performance.now;

  let now = 1000;
  let rafSeq = 0;
  let rafs: Array<{ id: number; cb: () => void }> = [];

  performance.now = () => now;
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (cb: () => void) => {
    const id = ++rafSeq;
    rafs.push({ id, cb });
    return id;
  };
  (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = (id: number) => {
    rafs = rafs.filter((r) => r.id !== id);
  };

  return {
    advance(ms: number) {
      now += ms;
      t.mock.timers.tick(ms);
    },
    tickFrame(stepMs = 100) {
      now += stepMs;
      t.mock.timers.tick(stepMs);
      const due = rafs;
      rafs = [];
      for (const r of due) r.cb();
    },
    restore() {
      performance.now = prevPerfNow;
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = prevRaf;
      (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = prevCancel;
    },
  };
}

interface FakeVideo {
  style: { transform: string };
  playbackRate: number;
  loop: boolean;
  paused: boolean;
  readyState: number;
  currentTime: number;
  duration: number;
}

function makeFakeVideo(overrides: Partial<FakeVideo> = {}): FakeVideo {
  return {
    style: { transform: '' },
    playbackRate: 1,
    loop: true,
    paused: false,
    readyState: 4,
    currentTime: 0,
    duration: 7.92,
    ...overrides,
  };
}

function harness(
  overrides: Partial<RoamDeps> & { blocked?: boolean; currentAnimValue?: string; video?: FakeVideo } = {},
) {
  const root = { style: { left: '', top: '', right: '', bottom: '' } } as unknown as HTMLDivElement;
  let center = { x: 600, y: 400 };
  let facing: 'left' | 'right' = 'left';
  let curAnim = overrides.currentAnimValue ?? '待机呼吸';
  const video = overrides.video ?? makeFakeVideo();
  const state = { blocked: overrides.blocked ?? false };
  const plays: Array<{ anim: string; once: boolean }> = [];
  const commits: Array<{ rx: number; ry: number }> = [];

  const deps: RoamDeps = {
    root: () => root,
    center: () => center,
    metrics: () => ({ size: 420, halfW: 210, halfH: 118.125, sideAllow: 131.25 }),
    animations: () => ANIMS,
    facing: () => facing,
    setFacing: (next) => {
      facing = next;
    },
    viewport: () => ({ width: 1440, height: 900 }),
    isBlocked: () => state.blocked,
    currentAnim: () => curAnim,
    frontVideo: () => video as unknown as HTMLVideoElement,
    play: (anim, once) => {
      curAnim = anim;
      plays.push({ anim, once });
    },
    setBox: () => {},
    commit: (c) => {
      center = { x: c.rx * 1440, y: c.ry * 900 };
      commits.push(c);
    },
    ...overrides,
  };

  return {
    roam: createRoam(deps),
    root,
    video,
    state,
    plays,
    commits,
    getFacing: () => facing,
    setAnim: (a: string) => (curAnim = a),
  };
}

describe('client/pet/motion/roam —— 2D 漫游与步态同步驱动', () => {
  test('默认开启全屏漫游：多段连走后回到 idle，期间倍速按步伐设置并在停步后复原 1.0x', (t) => {
    const rt = withFakeRuntime(t);
    const prevRand = Math.random;
    Math.random = () => 0; // chainMinLegs = 3，legPauseMs = 0，便于确定性推进连走链
    try {
      const h = harness({ animations: () => GAIT_ANIMS });
      h.roam.schedule(500);
      rt.advance(500);
      assert.equal(h.plays[0]?.anim, '漫游-小碎步');
      assert.equal(h.plays[0]?.once, false);
      assert.equal(h.roam.hasPending(), true);

      h.roam.start(h.video as unknown as HTMLVideoElement);
      assert.equal(h.roam.isActive(), true);
      assert.ok(h.video.playbackRate >= 0.85 && h.video.playbackRate <= 1.2);
      assert.equal(h.video.style.transform, h.getFacing() === 'right' ? 'scaleX(-1)' : '');

      // 跑完第 1 段：链上剩余段数 > 0 时不切回待机，且同款无缝循环可直接续播（无重复 play）
      for (let i = 0; i < 120 && h.roam.isActive(); i++) rt.tickFrame(150);
      assert.equal(h.roam.isActive(), false);
      assert.equal(h.commits.length, 1);
      assert.equal(h.plays[h.plays.length - 1]?.anim, '漫游-小碎步', '多段连走中第一段结束不应退回待机');

      // 触发链上第 2 段并继续完成第 2、第 3 段直到退回 idle
      rt.advance(50);
      assert.equal(h.plays.length, 1, '同款无缝循环接续第 2 段应直接复用前台视频、零切源闪烁');
      assert.equal(h.roam.isActive(), true);
      for (let leg = 0; leg < 4; leg++) {
        for (let i = 0; i < 120 && h.roam.isActive(); i++) rt.tickFrame(150);
        if (h.plays[h.plays.length - 1]?.anim === '待机呼吸') break;
        rt.advance(50);
      }
      assert.equal(h.plays[h.plays.length - 1]?.anim, '待机呼吸');
      assert.equal(h.video.playbackRate, 1, '整轮连走结束回到待机后必须恢复 1.0x 倍速');
    } finally {
      Math.random = prevRand;
      rt.restore();
    }
  });

  test('非无缝素材兜底：在坐姿 leadSec 阶段不发生窗口滑步，进入走路窗口后再正常推进', (t) => {
    const rt = withFakeRuntime(t);
    try {
      const video = makeFakeVideo({ currentTime: 0.2, duration: 7.92 });
      const h = harness({ video });
      h.roam.schedule(100);
      rt.advance(100);
      h.roam.start(video as unknown as HTMLVideoElement);
      const startLeft = h.root.style.left;

      // 仍在 leadSec=1.1s 之内：窗口不得发生滑移
      rt.tickFrame(150);
      rt.tickFrame(150);
      assert.equal(h.root.style.left === startLeft || h.root.style.left === '390px', true);

      // 进入走路区间（t=2.5s）：窗口开始平滑移动直到完结
      video.currentTime = 2.5;
      for (let i = 0; i < 120 && h.roam.isActive(); i++) rt.tickFrame(150);
      assert.equal(h.roam.isActive(), false);
      assert.equal(h.commits.length, 1);
    } finally {
      rt.restore();
    }
  });

  test('工作中阻塞不走；工作完成后恢复漫游', (t) => {
    const rt = withFakeRuntime(t);
    try {
      const h = harness({ blocked: true, currentAnimValue: '踩键盘捣乱', frontVideo: () => null });
      h.roam.startLoop();
      rt.advance(10000);
      assert.equal(h.plays.length, 0, '工作进行中不应排队漫游');

      h.state.blocked = false;
      h.setAnim('待机呼吸');
      h.roam.ensureScheduled(300);
      rt.advance(300);
      assert.equal(h.plays.length, 1);
      assert.equal(h.plays[0].anim, '小碎步急走');
    } finally {
      rt.restore();
    }
  });

  test('默认悬停停步；打开害羞躲鼠标时靠近立即触发躲避、移动中不被悬停打断且受冷却保护', (t) => {
    const rt = withFakeRuntime(t);
    try {
      const h = harness({ animations: () => GAIT_ANIMS, frontVideo: () => null });
      h.roam.schedule(100);
      rt.advance(100);
      h.roam.start();
      rt.tickFrame(100);
      h.roam.onHoverChange(true);
      assert.equal(h.roam.isActive(), false, '默认鼠标悬停应立刻停下');

      h.roam.onHoverChange(false);
      h.roam.setRuntime({ avoidCursor: true });
      h.roam.clearTimer();
      h.roam.onPointerMove(590, 400);
      assert.equal(h.plays[h.plays.length - 1]?.anim, '漫游-小碎步');
      h.roam.start();
      assert.equal(h.roam.isActive(), true);

      // 躲避进行中鼠标仍在身体上方移动：不应被悬停打断本次躲避
      h.roam.onHoverChange(true);
      h.roam.onPointerMove(592, 400);
      assert.equal(h.roam.isActive(), true, '躲鼠标途中不得被悬停逻辑打断');

      for (let i = 0; i < 80 && h.roam.isActive(); i++) rt.tickFrame(100);

      // 仍在冷却期内再次靠近：不应连续躲避导致点不到
      const countAfterFirst = h.plays.length;
      const curCenterX = h.root.style.left ? parseFloat(h.root.style.left) + 210 : 600;
      const curCenterY = h.root.style.top ? parseFloat(h.root.style.top) + 118.125 : 400;
      h.roam.onPointerMove(curCenterX - 10, curCenterY);
      assert.equal(h.plays.length, countAfterFirst, '冷却期内不应连续躲避导致点不到');

      // 超过冷却期后再次靠近：应再次触发躲避
      h.roam.onHoverChange(false);
      h.roam.clearTimer();
      rt.advance(4600);
      h.roam.onPointerMove(curCenterX - 10, curCenterY);
      assert.equal(h.plays.length, countAfterFirst + 1, '冷却期过后靠近应可再次触发躲避');
    } finally {
      rt.restore();
    }
  });

  test('方向切换即时对齐朝向与镜像（不插播 8 秒转身慢动作阻塞走路）', (t) => {
    const rt = withFakeRuntime(t);
    try {
      const h = harness({
        animations: () => GAIT_ANIMS,
        center: () => ({ x: 1300, y: 400 }),
        facing: () => 'right',
      });
      h.roam.schedule(100);
      rt.advance(100);
      assert.equal(h.plays[0]?.anim, '漫游-小碎步', '方向切换应直接对齐朝向开走，不插播 8s 东张西望转向');
      assert.equal(h.getFacing(), 'left');
      assert.equal(h.roam.hasPending(), true);
      h.roam.start(h.video as unknown as HTMLVideoElement);
      assert.equal(h.video.style.transform, '', '朝左走时 nativeFacing=left 不应镜像');
    } finally {
      rt.restore();
    }
  });

  test('多步态池连走全程锁定同一轮廓步态（不胖瘦交替），同时保留转向镜像、档位切换与工作暂停恢复', (t) => {
    const rt = withFakeRuntime(t);
    const prevRand = Math.random;
    // 在连走不同段之间刻意返回落入不同权重的随机数，验证不会中途切到别的胖瘦步态
    const seq = [0.05, 0.5, 0.0, 0.9, 0.2, 0.75, 0.95, 0.4, 0.85, 0.1, 0.6];
    let idx = 0;
    Math.random = () => {
      const v = seq[idx % seq.length];
      idx += 1;
      return v;
    };
    try {
      let curCenter = { x: 200, y: 400 };
      const h = harness({
        animations: () => MULTI_GAIT_ANIMS,
        center: () => curCenter,
        commit: (c) => {
          curCenter = { x: c.rx * 1440, y: c.ry * 900 };
          h.commits.push(c);
        },
      });
      h.roam.schedule(100);
      rt.advance(100);
      const boutGait = h.plays[0]?.anim;
      assert.ok(boutGait === '漫游-悠闲猫步' || boutGait === '漫游-小碎步' || boutGait === '漫游-开心小跑');
      h.roam.start(h.video as unknown as HTMLVideoElement);

      // 连走多段（含在右边界附近自动掉头镜像）：整轮未回 idle 前不得切换走路素材
      const seenTransforms = new Set<string>([h.video.style.transform]);
      let legCount = 0;
      for (let leg = 0; leg < 6; leg++) {
        legCount += 1;
        for (let i = 0; i < 160 && h.roam.isActive(); i++) rt.tickFrame(150);
        if (h.plays[h.plays.length - 1]?.anim === '待机呼吸') break;
        // 若接近右边界则在下一段自然掉头
        if (leg === 0) curCenter = { x: 1320, y: 400 };
        rt.advance(300);
        if (h.roam.isActive()) seenTransforms.add(h.video.style.transform);
      }
      assert.ok(legCount >= 3, 'normal 档应至少连走 3 段');
      assert.equal(h.plays[0]?.anim, boutGait);
      // 整轮行走期间只播过 1 次起走 + 1 次收尾回待机，绝不中途换源交替胖瘦
      assert.equal(h.plays.length, 2, `意外切源: ${JSON.stringify(h.plays)}`);
      assert.equal(h.plays[1]?.anim, '待机呼吸');
      assert.ok(seenTransforms.has('scaleX(-1)') && seenTransforms.has(''), '锁定步态后仍应正常左右镜像翻转');

      // 切档位（normal -> lively）+ 工作状态暂停与恢复
      h.plays.length = 0;
      h.roam.setRuntime({ pace: 'lively' });
      rt.advance(300);
      const livelyGait: string | undefined = h.plays[0]?.anim;
      assert.ok(
        livelyGait === '漫游-小碎步' || livelyGait === '漫游-开心小跑' || livelyGait === '漫游-急躁冲刺',
        `lively 档应抽中对应步态，实际=${livelyGait}`,
      );
      h.roam.start(h.video as unknown as HTMLVideoElement);
      assert.equal(h.roam.isActive(), true);

      // 工作状态开始：立即暂停当前漫游并复原倍速
      h.state.blocked = true;
      rt.tickFrame(100);
      assert.equal(h.roam.isActive(), false);
      assert.equal(h.video.playbackRate, 1);

      // 工作状态结束：重新调度并开启新一轮统一轮廓漫游
      h.state.blocked = false;
      h.setAnim('待机呼吸');
      h.roam.ensureScheduled(250);
      rt.advance(250);
      assert.ok(h.plays.length >= 2);
      const resumedGait: string | undefined = h.plays[h.plays.length - 1]?.anim;
      assert.ok(
        resumedGait === '漫游-小碎步' || resumedGait === '漫游-开心小跑' || resumedGait === '漫游-急躁冲刺',
        `恢复漫游应抽中 lively 档步态，实际=${resumedGait}`,
      );
    } finally {
      Math.random = prevRand;
      rt.restore();
    }
  });
});
