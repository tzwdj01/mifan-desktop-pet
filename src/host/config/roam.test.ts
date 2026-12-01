import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { DEFAULT_ROAM_CONFIG } from '../../shared/roam.ts';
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
      const movesRoam = (merged.main.animations as { moves?: { roam?: Array<{ name: string }> } })?.moves?.roam ?? [];
      assert.equal(movesRoam.length, 7, '内置配置应加载全部 7 条已就绪的 漫游-* 无缝循环步态');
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
});
