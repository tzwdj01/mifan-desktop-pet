/**
 * 热更新磁盘状态机单元测试：启动选路、健康固化、连续崩溃自动回滚与随包升级自动清理。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  activateStagedOverlay,
  decideBootTarget,
  markBootHealthy,
  MAX_PENDING_ATTEMPTS,
  overlayVersionDir,
  readHotUpdateState,
  recordBootCrashRollback,
} from './state.ts';

function makeOverlayEntry(hotRoot: string, version: string): string {
  const dir = overlayVersionDir(hotRoot, version);
  const entry = join(dir, 'lib', 'app-core.js');
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(entry, '// overlay', 'utf8');
  return entry;
}

describe('hot-update/state', () => {
  test('从冷激活到健康固化与跨版本升级自清理全流程', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mifan-hot-state-'));
    try {
      const hotRoot = join(dir, 'hot-update');
      const bundledRoot = join(dir, 'bundled');
      mkdirSync(join(bundledRoot, 'lib'), { recursive: true });
      writeFileSync(join(bundledRoot, 'lib', 'app-core.js'), '// bundled', 'utf8');

      // 初始无热更 → 回内置包
      const initial = decideBootTarget({ hotRoot, bundledRoot, bundledVersion: '1.3.1' });
      assert.equal(initial.mode, 'bundled');

      // 激活 1.3.2 覆盖层
      const entry132 = makeOverlayEntry(hotRoot, '1.3.2');
      activateStagedOverlay({ hotRoot, version: '1.3.2' });

      const boot1 = decideBootTarget({ hotRoot, bundledRoot, bundledVersion: '1.3.1' });
      assert.equal(boot1.mode, 'overlay');
      assert.equal(boot1.entryFile, entry132);
      assert.equal(boot1.overlayVersion, '1.3.2');
      assert.equal(readHotUpdateState(hotRoot).pendingAttempts, 1);

      // 健康标记清除 pending
      markBootHealthy({ hotRoot, version: '1.3.2', bundledVersion: '1.3.1' });
      const goodState = readHotUpdateState(hotRoot);
      assert.equal(goodState.lastGoodVersion, '1.3.2');
      assert.equal(goodState.pendingVersion, null);
      assert.equal(goodState.pendingAttempts, 0);

      // 用户后续手动升级到内置 1.4.0 → 自动停用并清理旧 1.3.2
      const upgraded = decideBootTarget({ hotRoot, bundledRoot, bundledVersion: '1.4.0' });
      assert.equal(upgraded.mode, 'bundled');
      assert.equal(existsSync(overlayVersionDir(hotRoot, '1.3.2')), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('待验证新版本超出重试次数或启动异常时自动回滚至 lastGoodVersion 与 bundled', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mifan-hot-rollback-'));
    try {
      const hotRoot = join(dir, 'hot-update');
      const bundledRoot = join(dir, 'bundled');
      mkdirSync(join(bundledRoot, 'lib'), { recursive: true });

      const entry132 = makeOverlayEntry(hotRoot, '1.3.2');
      activateStagedOverlay({ hotRoot, version: '1.3.2' });
      decideBootTarget({ hotRoot, bundledRoot, bundledVersion: '1.3.1' });
      markBootHealthy({ hotRoot, version: '1.3.2', bundledVersion: '1.3.1' });

      makeOverlayEntry(hotRoot, '1.3.3');
      activateStagedOverlay({ hotRoot, version: '1.3.3' });

      for (let i = 0; i < MAX_PENDING_ATTEMPTS; i += 1) {
        const t = decideBootTarget({ hotRoot, bundledRoot, bundledVersion: '1.3.1' });
        assert.equal(t.version, '1.3.3');
      }
      // 下次启动超限 → 自动回退至 1.3.2
      const fallback = decideBootTarget({ hotRoot, bundledRoot, bundledVersion: '1.3.1' });
      assert.equal(fallback.mode, 'overlay');
      assert.equal(fallback.version, '1.3.2');
      assert.equal(fallback.entryFile, entry132);
      assert.equal(fallback.rolledBackFrom, '1.3.3');

      // 如果 1.3.2 也启动期抛异常，recordBootCrashRollback 兜底回到内置包
      const safe = recordBootCrashRollback({
        hotRoot,
        failedVersion: '1.3.2',
        bundledRoot,
        bundledVersion: '1.3.1',
      });
      assert.equal(safe.mode, 'bundled');
      assert.equal(safe.rolledBackFrom, '1.3.2');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
