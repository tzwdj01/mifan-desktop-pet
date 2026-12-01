/**
 * `agent-hook.mjs` 与 `install-antigravity-hook.mjs` 单元测试与端到端回归测试。
 * @module mifan-pet/scripts/tests/agent-hook.test
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { clipTask, formatToolTask, mapHookPayload } from '../agent-hook.mjs';
import { HOOK_NAME } from '../install-antigravity-hook.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const AGENT_HOOK_SCRIPT = resolve(THIS_DIR, '../agent-hook.mjs');
const INSTALL_SCRIPT = resolve(THIS_DIR, '../install-antigravity-hook.mjs');

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runScript(scriptPath, args, opts = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    timeout: 5000,
    ...opts,
  });
}

function runScriptAsync(scriptPath, args, opts = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectRun(new Error(`Timeout running ${scriptPath}`));
    }, 5000);
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', (err) => {
      clearTimeout(timer);
      rejectRun(err);
    });
    child.once('close', (status) => {
      clearTimeout(timer);
      resolveRun({
        status,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
    if (opts.input !== undefined) {
      child.stdin.end(opts.input);
    } else {
      child.stdin.end();
    }
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('mapHookPayload —— Antigravity camelCase', () => {
  test('SessionStart 为 noop，PreInvocation 带 onlyIfInactive', () => {
    assert.deepEqual(mapHookPayload(JSON.stringify({ hookEventName: 'SessionStart' }), { antigravity: true }), {
      action: 'noop',
    });
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'PreInvocation', invocationNum: 1 }), { antigravity: true }),
      {
        action: 'set',
        state: 'thinking',
        task: '反重力正在思考方案…',
        onlyIfInactive: true,
      },
    );
  });

  test('PostToolUse 正确映射常见工具名、ask_question、超长截断与 error 字段', () => {
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'PostToolUse', toolCall: { name: 'edit_file' } })),
      { action: 'set', state: 'working', task: '反重力正在修改代码' },
    );
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'PostToolUse', toolCall: { name: 'read_file' } })),
      { action: 'set', state: 'working', task: '反重力正在阅读代码' },
    );
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'PostToolUse', toolCall: { name: 'run_command' } })),
      { action: 'set', state: 'working', task: '反重力正在执行命令' },
    );
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'PostToolUse', toolCall: { name: 'search_web' } })),
      { action: 'set', state: 'working', task: '反重力正在检索资料' },
    );
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'PostToolUse', toolCall: { name: 'invoke_subagent' } })),
      { action: 'set', state: 'working', task: '反重力正在调度协作任务' },
    );
    assert.deepEqual(mapHookPayload(JSON.stringify({ hookEventName: 'PostToolUse', toolCall: { name: 'list_dir' } })), {
      action: 'set',
      state: 'working',
      task: '反重力正在查看目录与资源',
    });
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'PostToolUse', toolCall: { name: 'ask_question' } })),
      { action: 'set', state: 'thinking', task: '收到回复，继续推进中…' },
    );
    assert.deepEqual(
      mapHookPayload(
        JSON.stringify({
          hookEventName: 'PostToolUse',
          toolCall: { name: 'run_command' },
          error: 'exit status 1',
        }),
      ),
      { action: 'set', state: 'error', task: '反重力工具出错：run_command' },
    );

    const longTool = 'very_long_custom_mcp_server_tool_name_exceeding_forty_chars';
    const longTask = formatToolTask(longTool, { isAntigravity: true });
    assert.ok(longTask && Array.from(longTask).length <= 40);
    assert.equal(clipTask('a'.repeat(50))?.length, 40);
  });

  test('PostInvocation 与 Stop 各类终止原因映射正确', () => {
    assert.deepEqual(mapHookPayload(JSON.stringify({ hookEventName: 'PostInvocation', invocationNum: 2 })), {
      action: 'set',
      state: 'result',
      task: '工具执行完成，正在整理结果…',
    });
    assert.deepEqual(mapHookPayload(JSON.stringify({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' })), {
      action: 'set',
      state: 'success',
      task: '反重力本轮任务完成！',
    });
    assert.deepEqual(mapHookPayload(JSON.stringify({ hookEventName: 'Stop', terminationReason: 'ERROR' })), {
      action: 'set',
      state: 'error',
      task: '反重力本轮执行出错',
    });
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'Stop', terminationReason: 'MAX_TOKEN_BUDGET_EXCEEDED' })),
      { action: 'set', state: 'error', task: '反重力本轮执行出错' },
    );
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', error: 'boom' })),
      { action: 'set', state: 'error', task: '反重力本轮执行出错' },
    );
    assert.deepEqual(mapHookPayload(JSON.stringify({ hookEventName: 'Stop', terminationReason: 'USER_CANCELED' })), {
      action: 'clear',
    });
    assert.deepEqual(mapHookPayload(JSON.stringify({ hookEventName: 'Stop', terminationReason: 'MAX_INVOCATIONS' })), {
      action: 'set',
      state: 'waiting',
      task: '反重力已达步数上限，等你确认',
    });
  });
});

describe('mapHookPayload —— Legacy Claude/Codex snake_case', () => {
  test('保持原有 snake_case 契约与文案', () => {
    assert.deepEqual(mapHookPayload(JSON.stringify({ hook_event_name: 'UserPromptSubmit' })), {
      action: 'set',
      state: 'thinking',
      task: '收到新指令，思考方案中…',
    });
    assert.deepEqual(mapHookPayload(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash' })), {
      action: 'set',
      state: 'working',
      task: '正在执行命令',
    });
    assert.deepEqual(
      mapHookPayload(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'ask_user_question' })),
      { action: 'set', state: 'waiting', task: '正在等你确认操作…' },
    );
    assert.deepEqual(mapHookPayload(JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash' })), {
      action: 'set',
      state: 'result',
      task: '工具执行完成，整理结果中…',
    });
    assert.deepEqual(mapHookPayload(JSON.stringify({ hook_event_name: 'Notification' })), {
      action: 'set',
      state: 'waiting',
      task: '正在等你确认操作…',
    });
    assert.deepEqual(mapHookPayload(JSON.stringify({ hook_event_name: 'PermissionRequest' })), {
      action: 'set',
      state: 'waiting',
      task: '正在等你确认操作…',
    });
    assert.deepEqual(mapHookPayload(JSON.stringify({ hook_event_name: 'Stop' })), {
      action: 'set',
      state: 'success',
      task: '当前回合已完成！',
    });
    assert.deepEqual(mapHookPayload(JSON.stringify({ hook_event_name: 'SubagentStop' })), {
      action: 'set',
      state: 'success',
      task: '当前回合已完成！',
    });
    assert.equal(mapHookPayload(JSON.stringify({ hook_event_name: 'UnknownEvent' })), null);
    assert.equal(mapHookPayload('{bad json'), null);
  });
});

describe('agent-hook.mjs 子进程端到端联动测试', () => {
  test('完整生命周期事件流、防抖、error 后恢复及 Token 校验', async () => {
    const tempHome = makeTempDir('mifan-dsh-');
    const token = 'test-hook-token-123';
    const requests = [];
    let currentState = null;
    let currentTask = null;

    const server = createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const authHeader = req.headers['x-dsh-pet-token'];
        assert.equal(authHeader, token);
        requests.push({ method: req.method, url: req.url, body: rawBody ? JSON.parse(rawBody) : null });

        if (req.method === 'GET' && req.url === '/dsh-pet-7340/work-status/meta') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ currentState, currentTask }));
          return;
        }
        if (req.method === 'POST' && req.url === '/dsh-pet-7340/work-status') {
          const body = JSON.parse(rawBody);
          currentState = body.state;
          if ('task' in body) currentTask = body.task;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ state: currentState, task: currentTask }));
          return;
        }
        if (req.method === 'DELETE' && req.url === '/dsh-pet-7340/work-status') {
          currentState = null;
          currentTask = null;
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const runtimeDir = join(tempHome, 'dsh-pet');
      mkdirSync(runtimeDir, { recursive: true });
      writeFileSync(join(runtimeDir, 'standalone-runtime.json'), JSON.stringify({ port: address.port, token }), 'utf8');
      const env = { ...process.env, DSH_HOME: tempHome };

      const send = (payload) =>
        runScriptAsync(AGENT_HOOK_SCRIPT, ['--stdin', '--antigravity'], {
          input: JSON.stringify(payload),
          env,
        });

      const r1 = await send({ hookEventName: 'PreInvocation', invocationNum: 1 });
      assert.equal(r1.status, 0);
      assert.equal(r1.stdout, '{}\n');
      assert.equal(r1.stderr, '');
      assert.equal(currentState, 'thinking');
      assert.equal(currentTask, '反重力正在思考方案…');

      const r2 = await send({ hookEventName: 'PostToolUse', toolCall: { id: 't1', name: 'edit_file' } });
      assert.equal(r2.status, 0);
      assert.equal(r2.stdout, '{}\n');
      assert.equal(currentState, 'working');
      assert.equal(currentTask, '反重力正在修改代码');

      // 进行中第 2 轮 PreInvocation：仅查 meta，不覆盖 working
      const reqCountBeforeSkip = requests.length;
      const r3 = await send({ hookEventName: 'PreInvocation', invocationNum: 2 });
      assert.equal(r3.status, 0);
      assert.equal(r3.stdout, '{}\n');
      assert.equal(currentState, 'working');
      assert.equal(currentTask, '反重力正在修改代码');
      assert.equal(requests.length, reqCountBeforeSkip + 1);
      assert.equal(requests.at(-1).method, 'GET');

      const r4 = await send({ hookEventName: 'PostInvocation', invocationNum: 2 });
      assert.equal(r4.status, 0);
      assert.equal(r4.stdout, '{}\n');
      assert.equal(currentState, 'result');

      const r5 = await send({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' });
      assert.equal(r5.status, 0);
      assert.equal(r5.stdout, '{}\n');
      assert.equal(currentState, 'success');

      const r6 = await send({ hookEventName: 'Stop', terminationReason: 'USER_CANCELED' });
      assert.equal(r6.status, 0);
      assert.equal(r6.stdout, '{}\n');
      assert.equal(currentState, null);

      // error 后下一轮 PreInvocation 应恢复为 thinking（反重力正在排查异常…）
      const r7 = await send({
        hookEventName: 'PostToolUse',
        toolCall: { id: 't2', name: 'run_command' },
        error: 'exit status 1',
      });
      assert.equal(r7.status, 0);
      assert.equal(r7.stdout, '{}\n');
      assert.equal(currentState, 'error');

      const r8 = await send({ hookEventName: 'PreInvocation', invocationNum: 3 });
      assert.equal(r8.status, 0);
      assert.equal(r8.stdout, '{}\n');
      assert.equal(currentState, 'thinking');
      assert.equal(currentTask, '反重力正在排查异常…');
    } finally {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
  });

  test('米饭未启动或非法 JSON 时 --antigravity 仍返回 {} 且无 stderr 报错', () => {
    const emptyHome = makeTempDir('mifan-empty-');
    const env = { ...process.env, DSH_HOME: emptyHome };

    const notRunning = runScript(AGENT_HOOK_SCRIPT, ['--stdin', '--antigravity'], {
      input: JSON.stringify({ hookEventName: 'PreInvocation', invocationNum: 1 }),
      env,
    });
    assert.equal(notRunning.status, 0);
    assert.equal(notRunning.stdout, '{}\n');
    assert.equal(notRunning.stderr, '');

    const badJson = runScript(AGENT_HOOK_SCRIPT, ['--stdin', '--antigravity'], {
      input: '{invalid json',
      env,
    });
    assert.equal(badJson.status, 0);
    assert.equal(badJson.stdout, '{}\n');
    assert.equal(badJson.stderr, '');
  });
});

describe('install-antigravity-hook.mjs', () => {
  test('--dry-run 不写盘且输出合法 JSON（不含 PreToolUse）', () => {
    const dir = makeTempDir('mifan-hooks-dry-');
    const target = join(dir, 'hooks.json');
    const res = runScript(INSTALL_SCRIPT, ['--dry-run', '--target', target]);
    assert.equal(res.status, 0);
    assert.equal(existsSync(target), false);

    const parsed = JSON.parse(res.stdout);
    const entry = parsed[HOOK_NAME];
    assert.equal(entry.enabled, true);
    assert.equal('PreToolUse' in entry, false);
    assert.equal(entry.PostToolUse[0].matcher, '');
    assert.ok(entry.PreInvocation[0].command.includes('--stdin --antigravity'));
    assert.equal(entry.PostInvocation.length, 1);
    assert.equal(entry.Stop.length, 1);
  });

  test('合并写入已有配置并生成备份，--uninstall 仅移除自身键', () => {
    const dir = makeTempDir('mifan-hooks-rw-');
    const target = join(dir, 'hooks.json');
    const original = {
      'existing-lint-hook': {
        enabled: true,
        Stop: [{ type: 'command', command: './lint.sh', timeout: 5 }],
      },
    };
    const originalText = `${JSON.stringify(original, null, 2)}\n`;
    writeFileSync(target, originalText, 'utf8');

    const installRes = runScript(INSTALL_SCRIPT, ['--target', target]);
    assert.equal(installRes.status, 0);

    const backupsAfterInstall = readdirSync(dir).filter((f) => f.startsWith('hooks.json.bak.'));
    assert.equal(backupsAfterInstall.length, 1);
    assert.equal(readFileSync(join(dir, backupsAfterInstall[0]), 'utf8'), originalText);

    const merged = JSON.parse(readFileSync(target, 'utf8'));
    assert.deepEqual(merged['existing-lint-hook'], original['existing-lint-hook']);
    assert.ok(merged[HOOK_NAME]);
    assert.equal('PreToolUse' in merged[HOOK_NAME], false);

    const uninstallRes = runScript(INSTALL_SCRIPT, ['--uninstall', '--target', target]);
    assert.equal(uninstallRes.status, 0);

    const afterUninstall = JSON.parse(readFileSync(target, 'utf8'));
    assert.deepEqual(afterUninstall['existing-lint-hook'], original['existing-lint-hook']);
    assert.equal(HOOK_NAME in afterUninstall, false);
  });
});
