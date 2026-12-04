import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { DEFAULT_ROAM_CONFIG, pickRoamBoutGait, roamChainLength } from '../../shared/roam.ts';
import type { Animations, RoamPace } from '../../shared/types.ts';
import { readAllConfig, saveUserConfig, type ConfigPaths } from '../config.ts';
import { topFieldValid } from './validate.ts';

const PETS = [
  {
    id: 'main',
    name: '米饭',
    size: 420,
    balanceEnabled: false,
    whisperEnabled: true,
    workStatusEnabled: true,
    fixedEnabled: false,
    display: 'desktop',
    position: { corner: 'bottom-right', marginX: 36, marginY: 48 },
  },
];

describe('host/config roam —— 默认配置、白名单保存与透传继承', () => {
  test('内置 assets/config.jsonc 默认启用全屏自由漫游', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-roam-default-'));
    try {
      const paths: ConfigPaths = {
        defaultFile: fileURLToPath(new URL('../../../assets/config.jsonc', import.meta.url)),
        userFile: join(dir, 'main-config.jsonc'),
        petDir: join(dir, 'pet'),
      };
      const merged = readAllConfig(paths);
      assert.deepEqual(merged.main.roam, DEFAULT_ROAM_CONFIG);
      assert.equal(merged.main.confineToScreen, false, '内置默认应允许跨屏漫游（不锁定单屏）');
      const movesRoam = (merged.main.animations as { moves?: { roam?: Array<{ name: string }> } })?.moves?.roam ?? [];
      assert.equal(movesRoam.length, 7, '内置配置应加载全部 7 条已就绪的 漫游-* 无缝循环步态');

      // 验证在真实 7 条漫游步态池下，三种活跃度档位单次行走回合内都严格锁定同一轮廓步态
      const anims = merged.main.animations as Animations;
      const paces: readonly RoamPace[] = ['slow', 'normal', 'lively'];
      for (const pace of paces) {
        const legs = roamChainLength(pace, () => 0.9);
        const first = pickRoamBoutGait(anims, pace, null, 0, null, () => 0.15);
        assert.ok(first !== null, `${pace} 档应能挑出起步步态`);
        let chainLeft = legs - 1;
        let step = 0;
        while (chainLeft > 0) {
          step += 1;
          const next = pickRoamBoutGait(anims, pace, first, chainLeft, first.name, () => (step * 0.37) % 1);
          assert.equal(next?.name, first.name, `${pace} 档单回合第 ${step + 1} 段不得切换步态导致胖瘦交替`);
          chainLeft -= 1;
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('readAllConfig：roam 进入 GLOBAL_DEFAULT_KEYS 且非法值回落默认', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-roam-merge-'));
    try {
      const petDir = join(dir, 'pet');
      mkdirSync(petDir, { recursive: true });
      const paths: ConfigPaths = {
        defaultFile: fileURLToPath(new URL('../../../assets/config.jsonc', import.meta.url)),
        userFile: join(dir, 'main-config.jsonc'),
        petDir,
      };
      writeFileSync(
        paths.userFile,
        JSON.stringify({ roam: { enabled: true, mode: 'edges', pace: 'lively', avoidCursor: true } }),
      );
      writeFileSync(join(petDir, 'cat-config.json'), JSON.stringify({ pets: [{ ...PETS[0], id: 'cat2' }] }));

      const merged = readAllConfig(paths);
      assert.deepEqual(merged.main.roam, { enabled: true, mode: 'edges', pace: 'lively', avoidCursor: true });
      assert.deepEqual(merged.cat.roam, { enabled: true, mode: 'edges', pace: 'lively', avoidCursor: true });

      writeFileSync(
        paths.userFile,
        JSON.stringify({ roam: { enabled: true, mode: 'invalid', pace: 'slow', avoidCursor: false } }),
      );
      const fallback = readAllConfig(paths);
      assert.deepEqual(fallback.main.roam, DEFAULT_ROAM_CONFIG);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('saveUserConfig：合法写入、非法拒绝、未传时透传保留', () => {
    const valid = saveUserConfig({
      pets: PETS,
      roam: { enabled: false, mode: 'bottom', pace: 'slow', avoidCursor: true, extra: 1 },
    });
    assert.deepEqual(valid?.roam, { enabled: false, mode: 'bottom', pace: 'slow', avoidCursor: true });

    assert.equal(
      saveUserConfig({ pets: PETS, roam: { enabled: true, mode: 'mars', pace: 'normal', avoidCursor: false } }),
      null,
    );
    assert.equal(
      saveUserConfig({ pets: PETS, roam: { enabled: 'yes', mode: 'full', pace: 'normal', avoidCursor: false } }),
      null,
    );

    const kept = saveUserConfig(
      { pets: PETS },
      { pets: PETS, roam: { enabled: true, mode: 'edges', pace: 'normal', avoidCursor: false } },
    );
    assert.deepEqual(kept?.roam, { enabled: true, mode: 'edges', pace: 'normal', avoidCursor: false });
  });

  test('validateConfig：校验可选 animations.moves.roam 步态列表', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-moves-roam-val-'));
    try {
      const petDir = join(dir, 'pet');
      mkdirSync(petDir, { recursive: true });
      const paths: ConfigPaths = {
        defaultFile: fileURLToPath(new URL('../../../assets/config.jsonc', import.meta.url)),
        userFile: join(dir, 'main-config.jsonc'),
        petDir,
      };
      const invalidAnims = {
        idle: ['待机呼吸'],
        turn: [],
        drag: [],
        clicks: [],
        moves: { default: {}, actions: [], roam: [{ name: 'bad', speedPxPerSec: -10 }] },
        categories: [],
        events: { balance: ['待机呼吸'] },
      };
      assert.equal(topFieldValid('animations', invalidAnims), false, '非正数 speedPxPerSec 的 moves.roam 应判为非法');
      writeFileSync(
        join(petDir, 'bad-config.json'),
        JSON.stringify({
          pets: [{ ...PETS[0], id: 'badpet' }],
          animations: invalidAnims,
        }),
      );
      const merged = readAllConfig(paths);
      const roamPool = (merged.bad.animations as { moves?: { roam?: Array<{ name: string }> } })?.moves?.roam ?? [];
      assert.ok(!roamPool.some((item) => item.name === 'bad'), '非法的 moves.roam 步态应被拒绝并回退到默认步态池');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('旧版 main-config.jsonc 含 animations 但缺 moves.roam 时，自动补齐内置 7 条漫游步态（含纤瘦猫步）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-legacy-anims-'));
    try {
      const paths: ConfigPaths = {
        defaultFile: fileURLToPath(new URL('../../../assets/config.jsonc', import.meta.url)),
        userFile: join(dir, 'main-config.jsonc'),
        petDir: join(dir, 'pet'),
      };
      const legacyUser = {
        animations: {
          idle: ['待机呼吸'],
          turn: ['东张西望转向'],
          drag: ['悬空挣扎'],
          clicks: ['点击-蹭蹭开心'],
          moves: {
            default: { minDist: 45, maxDist: 150, margin: 24, leadSec: 1.1, tailSec: 2.8 },
            actions: [{ name: '慢吞吞挪步', params: { minDist: 45, maxDist: 150, leadSec: 1.1, tailSec: 2.8 } }],
          },
          categories: [],
          events: { balance: ['待机呼吸'], whisper: ['碎碎念-歪头喵喵'], workStatus: ['东张西望转向'] },
        },
      };
      writeFileSync(paths.userFile, JSON.stringify(legacyUser), 'utf8');
      const merged = readAllConfig(paths);
      const roamPool =
        (merged.main.animations as { moves?: { roam?: Array<{ name: string; paces?: string[] }> } })?.moves?.roam ?? [];
      assert.equal(roamPool.length, 7, '旧用户配置缺少 moves.roam 时应继承全部 7 条无缝步行循环');
      assert.ok(roamPool.some((g) => g.name === '漫游-悠闲猫步' && g.paces?.includes('lively')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
