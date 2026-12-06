import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareSemver, createUpdateChecker, RELEASES_PAGE_URL } from './update-check.ts';

test('compareSemver 正确比对主次修订号与预发布后缀', () => {
  assert.equal(compareSemver('1.1.0', '1.0.0'), 1);
  assert.equal(compareSemver('v1.1.0', '1.1.0'), 0);
  assert.equal(compareSemver('1.10.0', '1.2.0'), 1);
  assert.equal(compareSemver('1.0.0', '1.1.0'), -1);
  assert.equal(compareSemver('1.1.0', '1.1.0-beta.1'), 1);
  assert.equal(compareSemver('1.1.0-rc.2', '1.1.0-rc.1'), 1);
});

test('createUpdateChecker 检测新版、缓存结果并在 force=true 时穿透缓存', async () => {
  let clock = 1000;
  let calls = 0;
  const checker = createUpdateChecker({
    currentVersion: '1.0.0',
    now: () => clock,
    ttlMs: 60_000,
    fetchImpl: async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          tag_name: calls === 1 ? 'v1.1.0' : 'v1.0.0',
          html_url: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v1.1.0',
          published_at: '2026-11-28T10:00:00Z',
          body: '新增 Codex 工作状态联动',
        }),
        { status: 200 },
      );
    },
  });

  const first = await checker.check(false);
  assert.equal(first.ok, true);
  assert.equal(first.currentVersion, '1.0.0');
  assert.equal(first.latestVersion, '1.1.0');
  assert.equal(first.hasUpdate, true);
  assert.equal(first.releaseUrl, 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v1.1.0');
  assert.equal(first.cached, undefined);

  clock += 10_000;
  const second = await checker.check(false);
  assert.equal(second.cached, true);
  assert.equal(second.hasUpdate, true);
  assert.equal(calls, 1);

  const forced = await checker.check(true);
  assert.equal(forced.ok, true);
  assert.equal(forced.hasUpdate, false);
  assert.equal(calls, 2);
});

test('createUpdateChecker 拦截非预期跳转域名并吞掉网络异常', async () => {
  const maliciousUrlChecker = createUpdateChecker({
    currentVersion: '1.0.0',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v2.0.0',
          html_url: 'https://evil.example.com/phishing',
        }),
        { status: 200 },
      ),
  });
  const res = await maliciousUrlChecker.check();
  assert.equal(res.ok, true);
  assert.equal(res.hasUpdate, true);
  assert.equal(res.releaseUrl, RELEASES_PAGE_URL);

  const errorChecker = createUpdateChecker({
    currentVersion: '1.0.0',
    fetchImpl: async () => new Response('rate limit', { status: 403 }),
  });
  const failed = await errorChecker.check();
  assert.equal(failed.ok, false);
  assert.equal(failed.hasUpdate, false);
  assert.equal(failed.releaseUrl, RELEASES_PAGE_URL);
  assert.match(failed.message ?? '', /限流/);

  const notFoundChecker = createUpdateChecker({
    currentVersion: '1.0.0',
    fetchImpl: async () => new Response('Not Found', { status: 404 }),
  });
  const notFound = await notFoundChecker.check();
  assert.equal(notFound.ok, false);
  assert.equal(notFound.hasUpdate, false);
  assert.equal(notFound.releaseUrl, RELEASES_PAGE_URL);
  assert.match(notFound.message ?? '', /暂未发布/);

  const offlineChecker = createUpdateChecker({
    currentVersion: '1.0.0',
    fetchImpl: async () => {
      throw new Error('ENOTFOUND');
    },
  });
  const offline = await offlineChecker.check();
  assert.equal(offline.ok, false);
  assert.equal(offline.hasUpdate, false);
});

test('createUpdateChecker 持久化 stateFile、支持 status() 与 ignoreVersion() 忽略逻辑', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mifan-update-state-'));
  const stateFile = join(dir, 'update-state.json');
  try {
    let clock = 1_700_000_000_000;
    let calls = 0;
    let latestTag = 'v1.2.0';

    const checkerA = createUpdateChecker({
      currentVersion: '1.1.0',
      stateFile,
      now: () => clock,
      ttlMs: 6 * 3600_000,
      fetchImpl: async () => {
        calls += 1;
        return new Response(
          JSON.stringify({
            tag_name: latestTag,
            html_url: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/' + latestTag,
          }),
          { status: 200 },
        );
      },
    });

    // 初始未检查：status() 不发外网请求
    const initialStatus = checkerA.status?.();
    assert.equal(calls, 0);
    assert.equal(initialStatus?.lastCheckedAt, undefined);
    assert.equal(initialStatus?.hasUpdate, false);

    // 首次检查落地 lastCheckedAt 与结果
    const checked = await checkerA.check(false);
    assert.equal(calls, 1);
    assert.equal(checked.hasUpdate, true);
    assert.equal(checked.latestVersion, '1.2.0');
    assert.ok(checked.lastCheckedAt);
    assert.equal(checked.ignored, undefined);

    // 忽略 1.2.0 后：status() 与新建实例 check(false) 均保留 ignored=true
    const afterIgnore = checkerA.ignoreVersion?.('v1.2.0');
    assert.equal(afterIgnore?.ignoredVersion, '1.2.0');
    assert.equal(afterIgnore?.ignored, true);

    clock += 60_000;
    const checkerB = createUpdateChecker({
      currentVersion: '1.1.0',
      stateFile,
      now: () => clock,
      ttlMs: 6 * 3600_000,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({ tag_name: latestTag }), { status: 200 });
      },
    });
    const persisted = checkerB.status?.();
    assert.equal(persisted?.ignoredVersion, '1.2.0');
    assert.equal(persisted?.ignored, true);
    assert.equal(calls, 1);

    // 走 Disk Seeded Cache：不发起网络请求直接命中
    const cachedCheck = await checkerB.check(false);
    assert.equal(cachedCheck.cached, true);
    assert.equal(cachedCheck.ignored, true);
    assert.equal(calls, 1);

    // 传入较短 ttlOverrideMs（如用户调小间隔）且远端发布 v1.3.0 时：触发请求并解除忽略标记
    clock += 3600_000;
    latestTag = 'v1.3.0';
    const nextCheck = await checkerB.check(false, 1800_000);
    assert.equal(calls, 2);
    assert.equal(nextCheck.latestVersion, '1.3.0');
    assert.equal(nextCheck.hasUpdate, true);
    assert.equal(nextCheck.ignored, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
