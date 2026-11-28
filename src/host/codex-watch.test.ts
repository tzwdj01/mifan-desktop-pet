import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mapCodexLine, startCodexWatch } from './codex-watch.ts';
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
