import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createUpdateScheduler,
  DEFAULT_UPDATE_CHECK_INTERVAL_HOURS,
  DEFAULT_UPDATE_STARTUP_DELAY_MS,
  normalizeUpdateIntervalHours,
  type UpdateScheduleCheckResult,
} from './update-scheduler.ts';

interface ScheduledTask {
  id: number;
  at: number;
  fn: () => void;
  cancelled: boolean;
}

function createFakeClock() {
  let now = 1_000_000;
  let nextId = 1;
  const tasks: ScheduledTask[] = [];
  const active = () => tasks.filter((t) => !t.cancelled);
  const advanceBy = async (ms: number): Promise<void> => {
    const target = now + ms;
    while (true) {
      const pending = active()
        .filter((t) => t.at <= target)
        .sort((a, b) => a.at - b.at);
      const next = pending[0];
      if (!next) break;
      now = next.at;
      next.cancelled = true;
      next.fn();
      await Promise.resolve();
      await Promise.resolve();
    }
    now = target;
  };
  return {
    now: () => now,
    setTimeoutFn: (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const id = nextId++;
      tasks.push({ id, at: now + ms, fn, cancelled: false });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (timerId: ReturnType<typeof setTimeout>): void => {
      const num = timerId as unknown as number;
      const found = tasks.find((t) => t.id === num);
      if (found) found.cancelled = true;
    },
    activeCount: () => active().length,
    advanceBy,
  };
}

test('normalizeUpdateIntervalHours 只放行白名单间隔并兜底默认 6 小时', () => {
  for (const valid of [1, 3, 6, 12, 24]) {
    assert.equal(normalizeUpdateIntervalHours(valid), valid);
  }
  for (const invalid of [0, -1, 2, 5, 48, 'abc', null, undefined]) {
    assert.equal(normalizeUpdateIntervalHours(invalid), DEFAULT_UPDATE_CHECK_INTERVAL_HOURS);
  }
});

test('启动 15 秒后首次检查、按小时间隔周期轮询、且同一新版本只提醒一次', async () => {
  const clock = createFakeClock();
  const checks: Array<{ force: boolean; intervalHours: number }> = [];
  const notified: string[] = [];
  let remoteLatest = '1.2.0';

  const scheduler = createUpdateScheduler({
    config: { enabled: true, intervalHours: 3 },
    hourMs: 1_000,
    startupDelayMs: 500,
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    runCheck: async (params): Promise<UpdateScheduleCheckResult> => {
      checks.push(params);
      return {
        ok: true,
        currentVersion: '1.1.0',
        latestVersion: remoteLatest,
        hasUpdate: true,
        releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v' + remoteLatest,
      };
    },
    onNotify: (res) => {
      if (res.latestVersion) notified.push(res.latestVersion);
    },
  });

  assert.equal(checks.length, 0);
  await clock.advanceBy(499);
  assert.equal(checks.length, 0);
  await clock.advanceBy(1);
  assert.equal(checks.length, 1);
  assert.deepEqual(checks[0], { force: false, intervalHours: 3 });
  assert.deepEqual(notified, ['1.2.0']);

  // 下一个 3 小时周期再次检查：同一版本 v1.2.0 不应重复提醒。
  await clock.advanceBy(3_000);
  assert.equal(checks.length, 2);
  assert.deepEqual(notified, ['1.2.0']);

  // 再下一个 3 小时周期发现 v1.3.0：新版本应提醒一次。
  remoteLatest = '1.3.0';
  await clock.advanceBy(3_000);
  assert.equal(checks.length, 3);
  assert.deepEqual(notified, ['1.2.0', '1.3.0']);

  scheduler.dispose();
  assert.equal(clock.activeCount(), 0);
});

test('关闭自动检查更新立即停止定时器；手动 checkNow 不受关闭影响；热改间隔立即重排', async () => {
  const clock = createFakeClock();
  const checks: Array<{ force: boolean; intervalHours: number }> = [];
  const notified: string[] = [];

  const scheduler = createUpdateScheduler({
    config: { enabled: true, intervalHours: 6 },
    hourMs: 1_000,
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    runCheck: async (params) => {
      checks.push(params);
      return {
        ok: true,
        currentVersion: '1.1.0',
        latestVersion: '1.2.0',
        hasUpdate: true,
        releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v1.2.0',
      };
    },
    onNotify: (res) => {
      if (res.latestVersion) notified.push(res.latestVersion);
    },
  });

  // 默认启动延迟为 15 秒
  await clock.advanceBy(DEFAULT_UPDATE_STARTUP_DELAY_MS - 1);
  assert.equal(checks.length, 0);
  assert.equal(clock.activeCount(), 1);

  // 关闭开关立刻清掉定时器
  scheduler.reconfigure({ enabled: false, intervalHours: 6 });
  assert.equal(clock.activeCount(), 0);
  assert.equal(scheduler.snapshot().enabled, false);
  await clock.advanceBy(60_000);
  assert.equal(checks.length, 0);

  // 关闭期间手动检查仍可执行 force=true
  const manual = await scheduler.checkNow();
  assert.equal(manual?.latestVersion, '1.2.0');
  assert.deepEqual(checks, [{ force: true, intervalHours: 6 }]);
  assert.equal(clock.activeCount(), 0);

  // 打开开关并改成 1 小时：1 小时后自动跑一次（之前刚 checkNow，剩余 1 小时）
  scheduler.reconfigure({ enabled: true, intervalHours: 1 });
  assert.equal(clock.activeCount(), 1);
  await clock.advanceBy(999);
  assert.equal(checks.length, 1);
  await clock.advanceBy(1);
  assert.equal(checks.length, 2);
  assert.deepEqual(checks[1], { force: false, intervalHours: 1 });

  // 在开关已打开时热改为 24 小时
  scheduler.reconfigure({ enabled: true, intervalHours: 24 });
  await clock.advanceBy(23_999);
  assert.equal(checks.length, 2);
  await clock.advanceBy(1);
  assert.equal(checks.length, 3);
  assert.deepEqual(checks[2], { force: false, intervalHours: 24 });

  scheduler.dispose();
});

test('ignore(version) 记录已忽略版本并抑制同版本提醒，发现更高版本仍提醒', async () => {
  const clock = createFakeClock();
  const notified: string[] = [];
  const ignoredPersisted: string[] = [];
  let remoteLatest = '1.2.0';
  let serverIgnored: string | undefined;

  const scheduler = createUpdateScheduler({
    config: { enabled: true, intervalHours: 1 },
    hourMs: 1_000,
    startupDelayMs: 100,
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    runCheck: async () => ({
      ok: true,
      currentVersion: '1.1.0',
      latestVersion: remoteLatest,
      hasUpdate: true,
      releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v' + remoteLatest,
      ...(serverIgnored ? { ignoredVersion: serverIgnored, ignored: remoteLatest === serverIgnored } : {}),
    }),
    onNotify: (res) => {
      if (res.latestVersion) notified.push(res.latestVersion);
    },
    onIgnore: (version) => {
      ignoredPersisted.push(version);
      serverIgnored = version;
    },
  });

  // 初始启动先发现 v1.2.0 -> 提醒
  await clock.advanceBy(100);
  assert.deepEqual(notified, ['1.2.0']);

  // 用户点「忽略此版本」后重建新调度器（模拟重启）并带上服务端 ignoredVersion
  await scheduler.ignore('v1.2.0');
  assert.deepEqual(ignoredPersisted, ['1.2.0']);
  scheduler.dispose();

  const restarted = createUpdateScheduler({
    config: { enabled: true, intervalHours: 1 },
    hourMs: 1_000,
    startupDelayMs: 100,
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    runCheck: async () => ({
      ok: true,
      currentVersion: '1.1.0',
      latestVersion: remoteLatest,
      hasUpdate: true,
      releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v' + remoteLatest,
      ignoredVersion: serverIgnored,
      ignored: remoteLatest === serverIgnored,
    }),
    onNotify: (res) => {
      if (res.latestVersion) notified.push(res.latestVersion);
    },
  });

  await clock.advanceBy(100);
  // 已忽略的 v1.2.0 不应再弹提醒
  assert.deepEqual(notified, ['1.2.0']);

  // 当远端升到 v1.3.0 时恢复提醒
  remoteLatest = '1.3.0';
  await clock.advanceBy(1_000);
  assert.deepEqual(notified, ['1.2.0', '1.3.0']);

  restarted.dispose();
});
