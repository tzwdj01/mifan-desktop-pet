/**
 * `apply-local-hot-update.mjs` 单元测试与真实引导状态机集成测试。
 * @module dsh-pet/scripts/tests/apply-local-hot-update.test
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  applyLocalHotUpdate,
  clearLocalHotUpdate,
  compareSemver,
  computeNextLocalVersion,
  hotUpdateRoot,
  overlayVersionDir,
  parseCliArgs,
  readLocalHotUpdateStatus,
  readState,
  resolveDshHome,
} from '../apply-local-hot-update.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '../..');
const SCRIPT_PATH = resolve(REPO_ROOT, 'scripts/apply-local-hot-update.mjs');
const STATE_TS_URL = pathToFileURL(resolve(REPO_ROOT, 'src/host/hot-update/state.ts')).href;
const REPO_VERSION = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version;
const NEXT_PATCH = (() => {
  const [major, minor, patch] = REPO_VERSION.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
})();

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runStateCheckInHostTs(code, envExtra = {}) {
  const res = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--import', './scripts/test-register.mjs', '--input-type=module', '-e', code],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, ...envExtra },
    },
  );
  assert.equal(res.status, 0, `host TS check failed:\nstdout=${res.stdout}\nstderr=${res.stderr}`);
  return res.stdout.trim();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('resolveDshHome 与 hotUpdateRoot', () => {
  test('默认落点为 ~/.dsh/dsh-pet/hot-update，与 src/app/bootstrap.ts 保持一致', () => {
    const savedDshHome = process.env.DSH_HOME;
    try {
      delete process.env.DSH_HOME;
      const expectedHome = join(process.env.USERPROFILE || process.env.HOME || homedir(), '.dsh');
      assert.equal(resolveDshHome(), expectedHome);
      assert.equal(hotUpdateRoot(expectedHome), join(expectedHome, 'dsh-pet', 'hot-update'));
    } finally {
      if (savedDshHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = savedDshHome;
    }
  });
});

describe('compareSemver 与 computeNextLocalVersion', () => {
  test('生成严格大于内置版本且小于下一正式补丁版的本地版本号', () => {
    const fixedNow = new Date(2026, 11, 6, 2, 30, 5);
    const v1 = computeNextLocalVersion({ baseVersion: '1.3.3', now: fixedNow });
    assert.equal(v1, '1.3.4-local.20261206023005');
    assert.equal(compareSemver(v1, '1.3.3'), 1);
    assert.equal(compareSemver(v1, '1.3.4'), -1);

    // 同一秒重复触发也必须严格递增
    const v2 = computeNextLocalVersion({ baseVersion: '1.3.3', activeVersion: v1, now: fixedNow });
    assert.equal(v2, '1.3.4-local.20261206023006');
    assert.equal(compareSemver(v2, v1), 1);
    assert.equal(compareSemver(v2, '1.3.4'), -1);
  });

  test('会避开更高 activeVersion 与曾回滚的版本号，并拒绝非法基础版本', () => {
    const fixedNow = new Date(2026, 11, 6, 2, 30, 5);
    const v = computeNextLocalVersion({
      baseVersion: '1.3.3',
      activeVersion: '1.3.4-local.20261206023005',
      rolledBackVersions: ['1.3.4-local.20261206023009'],
      now: fixedNow,
    });
    assert.equal(v, '1.3.4-local.20261206023010');

    const bumpedCore = computeNextLocalVersion({
      baseVersion: '1.3.3',
      activeVersion: '1.4.0',
      now: fixedNow,
    });
    assert.equal(bumpedCore, '1.4.1-local.20261206023005');

    assert.throws(() => computeNextLocalVersion({ baseVersion: 'invalid' }), /无效的基础版本号/);
  });
});

describe('applyLocalHotUpdate 与 bootstrap 状态机联动', () => {
  test('完整写入覆写包并正确过滤不需要的文件，且被 src/host/hot-update/state.ts 识别为 overlay', () => {
    const home = makeTempDir('mifan-hot-home-');
    const fixedNow = new Date(2026, 11, 6, 2, 31, 0);
    const applied = applyLocalHotUpdate({
      root: REPO_ROOT,
      home,
      skipBuild: true,
      now: fixedNow,
    });

    assert.equal(applied.baseVersion, REPO_VERSION);
    assert.equal(applied.version, `${NEXT_PATCH}-local.20261206023100`);
    assert.equal(applied.hotRoot, join(home, 'dsh-pet', 'hot-update'));
    assert.ok(existsSync(join(applied.targetDir, 'lib', 'app-core.js')));
    assert.ok(existsSync(join(applied.targetDir, 'runtime', 'electron-helper', 'main.js')));
    assert.ok(existsSync(join(applied.targetDir, 'assets', 'config.jsonc')));
    assert.equal(existsSync(join(applied.targetDir, 'lib', 'app.js')), false);
    assert.equal(existsSync(join(applied.targetDir, 'lib', 'app-core.js.map')), false);
    assert.equal(existsSync(join(applied.targetDir, 'lib', 'types')), false);

    const stagedPkg = JSON.parse(readFileSync(join(applied.targetDir, 'package.json'), 'utf8'));
    assert.equal(stagedPkg.version, applied.version);
    assert.ok(applied.webmCount >= 80);
    assert.ok(applied.memeCount >= 12);

    // 真实加载 TypeScript state.ts 验证启动选路、健康固化与升级正式版自动清理
    const out = runStateCheckInHostTs(
      `
      import assert from 'node:assert/strict';
      const mod = await import(${JSON.stringify(STATE_TS_URL)});
      const hotRoot = ${JSON.stringify(applied.hotRoot)};
      const bundledRoot = ${JSON.stringify(REPO_ROOT)};
      const bundledVersion = ${JSON.stringify(REPO_VERSION)};
      const nextPatchVersion = ${JSON.stringify(NEXT_PATCH)};
      assert.equal(mod.hotUpdateRoot(${JSON.stringify(home)}), hotRoot);
      const target1 = mod.decideBootTarget({ hotRoot, bundledRoot, bundledVersion });
      assert.equal(target1.mode, 'overlay');
      assert.equal(target1.version, ${JSON.stringify(applied.version)});
      assert.equal(target1.entryFile, ${JSON.stringify(join(applied.targetDir, 'lib', 'app-core.js'))});

      mod.markBootHealthy({ hotRoot, version: target1.version, bundledVersion });
      const stateAfterHealthy = mod.readHotUpdateState(hotRoot);
      assert.equal(stateAfterHealthy.pendingVersion, null);
      assert.equal(stateAfterHealthy.lastGoodVersion, target1.version);

      // 一旦未来安装正式 NEXT_PATCH 安装包，自动清理 local 覆写并退回 bundled
      const target2 = mod.decideBootTarget({ hotRoot, bundledRoot, bundledVersion: nextPatchVersion });
      assert.equal(target2.mode, 'bundled');
      console.log('HOST_STATE_OK');
      `,
    );
    assert.equal(out, 'HOST_STATE_OK');
    assert.equal(readdirSync(join(applied.hotRoot, 'versions')).length, 0);
  });

  test('拒绝不大于内置版本的 --version，且连续应用会保留 previous 并自动修剪过旧版本', () => {
    const home = makeTempDir('mifan-hot-prune-');
    assert.throws(
      () => applyLocalHotUpdate({ root: REPO_ROOT, home, skipBuild: true, version: REPO_VERSION }),
      /严格大于内置版本/,
    );

    const r1 = applyLocalHotUpdate({ root: REPO_ROOT, home, skipBuild: true, version: `${NEXT_PATCH}-local.1` });
    const r2 = applyLocalHotUpdate({ root: REPO_ROOT, home, skipBuild: true, version: `${NEXT_PATCH}-local.2` });
    assert.equal(r2.state.previousVersion, `${NEXT_PATCH}-local.1`);

    const r3 = applyLocalHotUpdate({ root: REPO_ROOT, home, skipBuild: true, version: `${NEXT_PATCH}-local.3` });
    assert.equal(r3.state.previousVersion, `${NEXT_PATCH}-local.2`);
    assert.equal(existsSync(r1.targetDir), false);
    assert.equal(existsSync(r2.targetDir), true);
    assert.equal(existsSync(r3.targetDir), true);
  });

  test('readLocalHotUpdateStatus 与 clearLocalHotUpdate 及 CLI 参数解析工作正常', () => {
    const home = makeTempDir('mifan-hot-cli-');
    const localVer = `${NEXT_PATCH}-local.10`;
    const applied = applyLocalHotUpdate({ root: REPO_ROOT, home, skipBuild: true, version: localVer });

    const statusBefore = readLocalHotUpdateStatus({ home });
    assert.equal(statusBefore.stateExists, true);
    assert.equal(statusBefore.state.activeVersion, localVer);
    assert.deepEqual(statusBefore.versions, [`v${localVer}`]);

    const statusCli = spawnSync(process.execPath, [SCRIPT_PATH, '--status', '--home', home], {
      encoding: 'utf8',
    });
    assert.equal(statusCli.status, 0);
    assert.ok(statusCli.stdout.includes(localVer));

    const clearRes = clearLocalHotUpdate({ home });
    assert.equal(clearRes.cleared, true);
    assert.deepEqual(clearRes.warnings, []);
    const stateAfterClear = readState(hotUpdateRoot(home));
    assert.equal(stateAfterClear.activeVersion, null);
    assert.equal(existsSync(overlayVersionDir(applied.hotRoot, localVer)), false);

    const helpCli = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], { encoding: 'utf8' });
    assert.equal(helpCli.status, 0);
    assert.match(helpCli.stdout, /hot-update:apply/);

    const badCli = spawnSync(process.execPath, [SCRIPT_PATH, '--unknown-flag'], { encoding: 'utf8' });
    assert.equal(badCli.status, 2);

    assert.deepEqual(parseCliArgs(['--no-build', '--version', `${NEXT_PATCH}-local.2`, '--home=C:\\tmp']), {
      mode: 'apply',
      skipBuild: true,
      version: `${NEXT_PATCH}-local.2`,
      home: 'C:\\tmp',
      help: false,
    });
  });
});
