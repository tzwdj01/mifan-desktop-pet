/**
 * `/work-status` 与 `/work-status/meta`、`/config/meta` 遥测契约测试。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PetRouteDeps } from './types.ts';
import { handleConfigRoutes } from './config/index.ts';
import { handleStateRoutes } from './state.ts';
import { PollStateStore } from '../state.ts';
import { createWorkStatusEventTracker, WorkStatusStore } from '../work-status.ts';

function jsonBody(res: Awaited<ReturnType<typeof handleStateRoutes>>): Record<string, unknown> {
  assert.equal(res?.kind, 'json');
  return (res as { obj: Record<string, unknown> }).obj;
}

describe('work-status & telemetry routes', () => {
  test('POST /work-status 与 GET /work-status/meta、/config/meta 正确记录 hook 来源和日志', async () => {
    const workStatus = new WorkStatusStore();
    const tracker = createWorkStatusEventTracker();
    const state = new PollStateStore();
    const infos: string[] = [];
    let seq = 0;

    const metaSnapshot = () => {
      const snap = workStatus.snapshot();
      const ev = tracker.read();
      return {
        codexWatchEnabled: true,
        watchedRoots: [{ path: '/Users/demo/.codex/sessions', exists: true }],
        trackedFiles: 2,
        lastEventAt: ev.lastEventAt,
        lastEventSource: ev.lastEventSource,
        currentState: snap.state,
        currentTask: snap.task,
      };
    };

    const deps = {
      EXTERNAL_WORK_SESSION: 'api',
      ctx: {},
      log: {
        info: (msg: string) => infos.push(msg),
        warn: () => {},
        error: () => {},
        debug: () => {},
        file: '/tmp/logs.txt',
      },
      memesUserRoot: '/tmp/memes',
      thumbUserRoot: '/tmp/thumbs',
      userConfigPath: '/tmp/main-config.jsonc',
      userRoot: '/tmp/user',
      state,
      workStatus,
      nextExternalWorkSeq: () => (seq += 1),
      publishWorkStatus: () => {
        const snap = workStatus.snapshot();
        state.writeSection('workStatus', { state: snap.state, task: snap.task, sessionId: null });
      },
      recordWorkStatusEvent: (ev: { source: 'watcher' | 'hook'; at?: string }) => tracker.record(ev),
      workStatusMeta: metaSnapshot,
    } as unknown as PetRouteDeps;

    const postRes = await handleStateRoutes(deps, {
      url: new URL('http://127.0.0.1/dsh-pet-7340/work-status'),
      rest: 'work-status',
      method: 'POST',
      body: JSON.stringify({ state: 'working', task: '运行单元测试' }),
    });
    assert.deepEqual(jsonBody(postRes), { state: 'working', task: '运行单元测试' });
    assert.ok(infos.some((m) => m.includes('idle->working source=hook')));

    const metaRes = await handleStateRoutes(deps, {
      url: new URL('http://127.0.0.1/dsh-pet-7340/work-status/meta'),
      rest: 'work-status/meta',
      method: 'GET',
    });
    const meta = jsonBody(metaRes);
    assert.equal(meta.codexWatchEnabled, true);
    assert.equal(meta.trackedFiles, 2);
    assert.equal(meta.lastEventSource, 'hook');
    assert.equal(meta.currentState, 'working');
    assert.equal(meta.currentTask, '运行单元测试');
    assert.ok(typeof meta.lastEventAt === 'string' && meta.lastEventAt.length > 0);

    const cfgMetaRes = await handleConfigRoutes(deps, {
      url: new URL('http://127.0.0.1/dsh-pet-7340/config/meta'),
      rest: 'config/meta',
      method: 'GET',
    });
    const cfgMeta = jsonBody(cfgMetaRes);
    assert.deepEqual(cfgMeta.workStatusMeta, meta);

    const delRes = await handleStateRoutes(deps, {
      url: new URL('http://127.0.0.1/dsh-pet-7340/work-status'),
      rest: 'work-status',
      method: 'DELETE',
    });
    assert.equal(delRes?.kind, 'text');
    assert.equal((delRes as { status: number }).status, 204);
    assert.ok(infos.some((m) => m.includes('working->idle source=hook')));
  });

  test('GET /work-status/meta 仅允许 GET，缺少 workStatusMeta 时返回安全默认值', async () => {
    const deps = {
      workStatus: new WorkStatusStore(),
    } as unknown as PetRouteDeps;

    const bad = await handleStateRoutes(deps, {
      url: new URL('http://127.0.0.1/dsh-pet-7340/work-status/meta'),
      rest: 'work-status/meta',
      method: 'POST',
    });
    assert.equal(bad?.kind, 'json');
    assert.equal((bad as { status?: number }).status, 405);

    const ok = await handleStateRoutes(deps, {
      url: new URL('http://127.0.0.1/dsh-pet-7340/work-status/meta'),
      rest: 'work-status/meta',
      method: 'GET',
    });
    assert.deepEqual(jsonBody(ok), {
      codexWatchEnabled: false,
      watchedRoots: [],
      trackedFiles: 0,
      lastEventAt: null,
      lastEventSource: null,
      currentState: null,
      currentTask: null,
    });
  });
});
