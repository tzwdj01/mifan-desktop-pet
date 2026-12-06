import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';
import { mapAntigravityLine, resolveAntigravityBrainRoots, startAntigravityWatch } from './antigravity-watch.ts';
import type { HostNotifyFrame } from './notify-events.ts';
import { WorkStatusStore } from './work-status.ts';

test('mapAntigravityLine 精确映射 Antigravity 各步状态与通知', () => {
  assert.deepEqual(
    mapAntigravityLine('{"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"你好"}'),
    {
      state: 'thinking',
      task: 'Antigravity 收到新消息，开始思考…',
    },
  );

  assert.deepEqual(
    mapAntigravityLine('{"source":"MODEL","type":"PLANNER_RESPONSE","status":"RUNNING","thinking":"分析中"}'),
    {
      state: 'thinking',
      task: 'Antigravity 正在深度思考…',
    },
  );

  assert.deepEqual(
    mapAntigravityLine(
      '{"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"run_command"}]}',
    ),
    {
      state: 'working',
      task: 'Antigravity 正在执行终端命令',
    },
  );

  const longTool = mapAntigravityLine(
    '{"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"very_long_mcp_tool_name_for_antigravity_that_exceeds_forty_chars"}]}',
  );
  assert.equal(longTool?.state, 'working');
  assert.equal(Array.from(longTool?.task ?? '').length, 40);
  assert.match(longTool?.task ?? '', /^Antigravity 正在调用 very_long_.*…$/);

  const ask = mapAntigravityLine(
    '{"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"ask_question"}]}',
  );
  assert.equal(ask?.state, 'waiting');
  assert.equal(ask?.notify?.type, 'approval/requested');

  assert.deepEqual(mapAntigravityLine('{"source":"MODEL","type":"GENERIC","status":"DONE","content":"ok"}'), {
    state: 'result',
    task: 'Antigravity 工具完成，整理结果中…',
  });

  const done = mapAntigravityLine(
    '{"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"已完成 2 项改动"}',
  );
  assert.equal(done?.state, 'success');
  assert.equal(done?.notify?.type, 'session/event');

  const err = mapAntigravityLine('{"source":"MODEL","type":"GENERIC","status":"ERROR","error":"Permission denied"}');
  assert.equal(err?.state, 'error');
  assert.equal(err?.notify?.type, 'host/agent-error');

  assert.equal(mapAntigravityLine('{"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","content":"hi"}'), null);
  assert.equal(mapAntigravityLine('bad-json'), null);
});

test('resolveAntigravityBrainRoots 合并环境变量与默认 brain 目录并去重', () => {
  const roots = resolveAntigravityBrainRoots({
    home: join(tmpdir(), 'agy-home'),
    env: {
      DSH_PET_ANTIGRAVITY_BRAIN_DIRS: `${join(tmpdir(), 'extra-a')}${delimiter}${join(tmpdir(), 'extra-b')}`,
    },
  });
  assert.equal(roots[0], resolve(join(tmpdir(), 'extra-a')));
  assert.equal(roots[1], resolve(join(tmpdir(), 'extra-b')));
  assert.ok(roots.includes(resolve(join(tmpdir(), 'agy-home', '.gemini', 'antigravity', 'brain'))));
  assert.ok(roots.includes(resolve(join(tmpdir(), 'agy-home', '.gemini', 'antigravity-cli', 'brain'))));
  assert.ok(roots.includes(resolve(join(tmpdir(), 'agy-home', '.gemini', 'antigravity-ide', 'brain'))));
});

test('startAntigravityWatch 跳过历史、感知新会话、支持动态开关并自动清回空闲', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mifan-agy-watch-'));
  try {
    const oldConvLogs = join(dir, 'conv-old', '.system_generated', 'logs');
    mkdirSync(oldConvLogs, { recursive: true });
    const oldLog = join(oldConvLogs, 'transcript.jsonl');
    // 启动前历史记录不得在启动时重放
    writeFileSync(
      oldLog,
      `${JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'old' })}\n`,
      'utf8',
    );

    const store = new WorkStatusStore();
    let seq = 0;
    let enabled = true;
    let publishCount = 0;
    const notifies: HostNotifyFrame[] = [];
    const watcher = startAntigravityWatch({
      brainRoots: [dir],
      workStatus: store,
      publishWorkStatus: () => {
        publishCount += 1;
      },
      pushNotifyFrame: (frame) => notifies.push(frame),
      nextSeq: () => (seq += 1),
      enabled: () => enabled,
      pollMs: 5000,
      terminalClearMs: 80,
    });

    try {
      watcher.pollNow();
      assert.equal(store.snapshot().state, null, '历史记录不得在启动时重放');
      assert.equal(publishCount, 0);

      // 新建会话目录并写入增量事件（必须从头读取）
      const newConvLogs = join(dir, 'conv-new', '.system_generated', 'logs');
      mkdirSync(newConvLogs, { recursive: true });
      const newLog = join(newConvLogs, 'transcript.jsonl');
      writeFileSync(
        newLog,
        `${JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'edit_file' }] })}\n`,
        'utf8',
      );
      watcher.pollNow();
      assert.equal(store.snapshot().state, 'working');
      assert.equal(store.snapshot().task, 'Antigravity 正在修改代码文件');

      // 动态关闭监听应立即清空状态，且期间写入不被补播
      enabled = false;
      appendFileSync(
        newLog,
        `${JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'ask_question' }] })}\n`,
        'utf8',
      );
      watcher.pollNow();
      assert.equal(store.snapshot().state, null);

      // 重新开启后仅追踪后续新事件，正常进入完成态并自动归零
      enabled = true;
      appendFileSync(
        newLog,
        `${JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: '全部完成！' })}\n`,
        'utf8',
      );
      watcher.pollNow();
      assert.equal(store.snapshot().state, 'success');
      assert.equal(notifies[notifies.length - 1]?.type, 'session/event');
      assert.equal(watcher.getStatus().lastEventSource, 'antigravity-watcher');

      await new Promise((r) => setTimeout(r, 140));
      assert.equal(store.snapshot().state, null, '终态后应自动清回空闲');
    } finally {
      watcher.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
