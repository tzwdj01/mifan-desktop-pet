import assert from 'node:assert/strict';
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
