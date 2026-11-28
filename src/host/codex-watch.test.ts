import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';
import { mapCodexLine, resolveSessionsRoots, startCodexWatch } from './codex-watch.ts';
import type { HostNotifyFrame } from './notify-events.ts';
import { WorkStatusStore } from './work-status.ts';

test('mapCodexLine 精确映射 6 种 Codex 工作状态与通知', () => {
  assert.deepEqual(mapCodexLine('{"type":"event_msg","payload":{"type":"task_started"}}'), {
    state: 'thinking',
    task: 'Codex 收到新任务，开始思考…',
  });

  assert.deepEqual(mapCodexLine('{"type":"response_item","payload":{"type":"reasoning"}}'), {
    state: 'thinking',
    task: 'Codex 正在深度思考…',
  });

  assert.deepEqual(mapCodexLine('{"type":"response_item","payload":{"type":"custom_tool_call","name":"exec"}}'), {
    state: 'working',
    task: 'Codex 正在执行终端命令',
  });

  const longTool = mapCodexLine(
    '{"type":"response_item","payload":{"type":"function_call","name":"very_long_mcp_tool_name_that_exceeds_forty_code_points_easily"}}',
  );
  assert.equal(longTool?.state, 'working');
  assert.equal(Array.from(longTool?.task ?? '').length, 40);
  assert.match(longTool?.task ?? '', /^Codex 正在调用 very_long_.*…$/);

  assert.deepEqual(mapCodexLine('{"type":"response_item","payload":{"type":"custom_tool_call_output"}}'), {
    state: 'result',
    task: 'Codex 工具完成，整理结果中…',
  });

  const waiting = mapCodexLine('{"type":"event_msg","payload":{"type":"approval_requested"}}');
  assert.equal(waiting?.state, 'waiting');
  assert.equal(waiting?.notify?.type, 'approval/requested');

  const done = mapCodexLine(
    '{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"已修改 3 个文件并全部通过测试"}}',
  );
  assert.equal(done?.state, 'success');
  assert.equal(done?.notify?.type, 'session/event');

  const aborted = mapCodexLine('{"type":"event_msg","payload":{"type":"turn_aborted"}}');
  assert.equal(aborted?.state, 'error');
  assert.equal(aborted?.notify?.type, 'host/agent-error');

  assert.equal(mapCodexLine('not-json'), null);
  assert.equal(mapCodexLine('{"type":"token_usage_record"}'), null);
});

test('startCodexWatch 跳过启动前历史日志、实时流式推进并在终态后自动清回空闲', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mifan-codex-watch-'));
  try {
    const dayDir = join(dir, 'sessions', '2026', '11', '28');
    mkdirSync(dayDir, { recursive: true });
    const existingLog = join(dayDir, 'rollout-2026-11-28T10-00-00.jsonl');
    // 启动前已落盘的进行中事件：绝不可重放
    writeFileSync(existingLog, `${JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } })}\n`, 'utf8');

    const store = new WorkStatusStore();
    let seq = 0;
    let publishCount = 0;
    const notifies: HostNotifyFrame[] = [];
    const watcher = startCodexWatch({
      codexHome: dir,
      workStatus: store,
      publishWorkStatus: () => {
        publishCount += 1;
      },
      pushNotifyFrame: (frame) => notifies.push(frame),
      nextSeq: () => (seq += 1),
      pollMs: 5000,
      terminalClearMs: 80,
    });

    try {
      watcher.pollNow();
      assert.equal(store.snapshot().state, null, '历史记录不得在启动时重放');
      assert.equal(publishCount, 0);

      // 分片追加（模拟半行写入再补全换行）
      const halfLine = JSON.stringify({
        type: 'response_item',
        payload: { type: 'custom_tool_call', name: 'apply_patch' },
      });
      appendFileSync(existingLog, halfLine.slice(0, 20), 'utf8');
      watcher.pollNow();
      assert.equal(store.snapshot().state, null, '未闭合的半行先缓冲不解析');

      appendFileSync(existingLog, halfLine.slice(20) + '\n', 'utf8');
      watcher.pollNow();
      assert.equal(store.snapshot().state, 'working');
      assert.equal(store.snapshot().task, 'Codex 正在修改代码文件');

      // 新建一条 rollout 文件（启动后创建）→ 从第 0 字节读起
      const nextLog = join(dayDir, 'rollout-2026-11-28T12-00-00.jsonl');
      writeFileSync(
        nextLog,
        [
          JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }),
          JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output' } }),
          JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: '搞定了' } }),
        ].join('\n') + '\n',
        'utf8',
      );
      watcher.pollNow();
      // existingLog 处于 working (priority 40)，nextLog 为 success (priority 20)
      assert.equal(store.stateOf('codex:rollout-2026-11-28T12-00-00.jsonl'), 'success');
      assert.equal(notifies[notifies.length - 1]?.type, 'session/event');

      // 把 existingLog 也推到 task_complete → 快照进入 success
      appendFileSync(
        existingLog,
        `${JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })}\n`,
        'utf8',
      );
      watcher.pollNow();
      assert.equal(store.snapshot().state, 'success');

      // 超过 terminalClearMs (80ms) 后自动清回空闲
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(store.snapshot().state, null);
      assert.equal(store.snapshot().task, null);
    } finally {
      watcher.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveSessionsRoots 支持多根目录合并去重并隔离显式参数', () => {
  const customA = '/tmp/codex-a';
  const customB = '/tmp/codex-b';
  assert.deepEqual(resolveSessionsRoots({ codexHomes: [customA, customA, customB] }), [
    resolve(customA, 'sessions'),
    resolve(customB, 'sessions'),
  ]);

  const envRoots = resolveSessionsRoots({
    home: '/Users/demo',
    env: {
      CODEX_HOME: '/Users/demo/.codex-custom',
      DSH_PET_CODEX_SESSIONS_DIRS: ['/Users/demo/.codex/sessions', '/tmp/extra-sessions'].join(delimiter),
    },
  });
  assert.deepEqual(envRoots, [
    resolve('/Users/demo/.codex-custom/sessions'),
    resolve('/Users/demo/.codex/sessions'),
    resolve('/tmp/extra-sessions'),
  ]);
});

test('startCodexWatch 支持多根目录延迟出现、输出启动与状态迁移日志并提供遥测快照', async () => {
  const rootA = mkdtempSync(join(tmpdir(), 'mifan-cw-a-'));
  const rootBParent = mkdtempSync(join(tmpdir(), 'mifan-cw-b-'));
  const sessionsA = join(rootA, 'sessions');
  const sessionsB = join(rootBParent, 'sessions');
  mkdirSync(sessionsA, { recursive: true });
  try {
    const store = new WorkStatusStore();
    const infos: string[] = [];
    const seenEvents: Array<{ state: string; source: string }> = [];
    let seq = 0;
    let fakeNow = Date.parse('2026-11-28T13:00:00.000Z');
    const watcher = startCodexWatch({
      sessionsRoots: [sessionsA, sessionsB],
      workStatus: store,
      publishWorkStatus: () => {},
      nextSeq: () => (seq += 1),
      now: () => (fakeNow += 1000),
      pollMs: 5000,
      terminalClearMs: 5000,
      onEvent: (ev) => seenEvents.push({ state: ev.state, source: ev.source }),
      log: {
        info: (msg) => infos.push(msg),
        warn: () => {},
        debug: () => {},
      },
    });
    try {
      assert.ok(infos.some((m) => m.includes('[codex-watch] started') && m.includes('initialFiles=0')));
      const initStatus = watcher.getStatus();
      assert.equal(initStatus.enabled, true);
      assert.equal(initStatus.watchedRoots.length, 2);
      assert.equal(initStatus.watchedRoots[0].exists, true);
      assert.equal(initStatus.watchedRoots[1].exists, false);
      assert.equal(initStatus.lastEventAt, null);
      assert.equal(initStatus.lastEventSource, null);

      // rootB 在启动后才创建并写入 rollout 日志
      const dayB = join(sessionsB, '2026', '11', '28');
      mkdirSync(dayB, { recursive: true });
      const fileB = join(dayB, 'rollout-2026-11-28T21-00-00.jsonl');
      writeFileSync(
        fileB,
        `${JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec' } })}\n`,
        'utf8',
      );
      watcher.pollNow();

      const status = watcher.getStatus();
      assert.equal(status.watchedRoots[1].exists, true);
      assert.equal(status.trackedFiles, 1);
      assert.equal(status.lastEventSource, 'watcher');
      assert.equal(status.lastState, 'working');
      assert.equal(status.lastTask, 'Codex 正在执行终端命令');
      assert.ok(status.lastEventAt);
      assert.equal(seenEvents.length, 1);
      assert.ok(infos.some((m) => m.includes('root became available')));
      assert.ok(infos.some((m) => m.includes('idle->working source=watcher')));
    } finally {
      watcher.stop();
    }
  } finally {
    rmSync(rootA, { recursive: true, force: true });
    rmSync(rootBParent, { recursive: true, force: true });
  }
});
