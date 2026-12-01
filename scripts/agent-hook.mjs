#!/usr/bin/env node
/**
 * 通用 AI 编程工具工作状态上报脚本（零三方依赖，可直接用于 Antigravity / Codex / Claude Hooks 或 CLI 测试）。
 *
 * 用法：
 *   node scripts/agent-hook.mjs <thinking|working|result|waiting|success|error|clear> [任务描述]
 *   echo '{"hook_event_name":"PreToolUse","tool_name":"Bash"}' | node scripts/agent-hook.mjs --stdin
 *   echo '{"hookEventName":"PreInvocation","invocationNum":1}' | node scripts/agent-hook.mjs --stdin --antigravity
 *
 * 约定：米饭桌宠未启动或网络超时时静默以退出码 0 结束（加 --strict 时才返回非零码），绝不阻塞编码 Agent 主流程；
 *       Antigravity 模式下无论上报成功与否均向 stdout 输出 `{}`，避免干扰 Agent Hooks 协议解析。
 * @module mifan-pet/scripts/agent-hook
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VALID_STATES = new Set(['thinking', 'working', 'result', 'waiting', 'success', 'error']);
const ACTIVE_STATES = new Set(['thinking', 'working', 'result']);
const TASK_MAX = 40;

const TOOL_TASK_LABELS = {
  read_file: '正在阅读代码',
  view_file: '正在阅读代码',
  view_file_outline: '正在阅读代码',
  view_code_item: '正在阅读代码',
  edit_file: '正在修改代码',
  write_file: '正在修改代码',
  replace_file_content: '正在修改代码',
  multi_replace_file_content: '正在修改代码',
  write_to_file: '正在修改代码',
  apply_patch: '正在修改代码',
  edit: '正在修改代码',
  run_command: '正在执行命令',
  bash: '正在执行命令',
  shell: '正在执行命令',
  exec: '正在执行命令',
  search_web: '正在检索资料',
  grep_search: '正在检索资料',
  find_by_name: '正在检索资料',
  grep: '正在检索资料',
  search: '正在检索资料',
  find: '正在检索资料',
  invoke_subagent: '正在调度协作任务',
  send_message: '正在调度协作任务',
  swarm: '正在调度协作任务',
  run_workflow: '正在调度协作任务',
  ask_question: '正在等你确认…',
  ask_user_question: '正在等你确认…',
  list_dir: '正在查看目录与资源',
  list_resources: '正在查看目录与资源',
  read_resource: '正在查看目录与资源',
};

function dshHome(env = process.env) {
  return env.DSH_HOME || join(homedir(), '.dsh');
}

export function clipTask(text) {
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return undefined;
  const points = Array.from(flat);
  return points.length > TASK_MAX ? `${points.slice(0, TASK_MAX - 1).join('')}…` : flat;
}

export function formatToolTask(toolName, opts = {}) {
  const name = String(toolName ?? '').trim();
  const mapped = TOOL_TASK_LABELS[name.toLowerCase()];
  const base = mapped ?? (name ? `正在调用 ${name}` : '正在执行操作…');
  const text = opts.isAntigravity && !base.startsWith('反重力') ? `反重力${base}` : base;
  return clipTask(text);
}

function readStdinSafe() {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolveStdin) => {
    const chunks = [];
    let bytes = 0;
    const timer = setTimeout(() => resolveStdin(Buffer.concat(chunks).toString('utf8')), 300);
    process.stdin.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes <= 65536) chunks.push(chunk);
    });
    process.stdin.once('end', () => {
      clearTimeout(timer);
      resolveStdin(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.once('error', () => {
      clearTimeout(timer);
      resolveStdin('');
    });
  });
}

function extractToolName(obj) {
  if (obj.toolCall && typeof obj.toolCall === 'object' && typeof obj.toolCall.name === 'string') {
    return obj.toolCall.name.trim();
  }
  if (typeof obj.tool_name === 'string') {
    return obj.tool_name.trim();
  }
  return '';
}

export function mapHookPayload(raw, opts = {}) {
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const isAntigravity = Boolean(opts.antigravity) || (typeof obj.hookEventName === 'string' && !obj.hook_event_name);
  const event = String(obj.hookEventName || obj.hook_event_name || obj.event || '');
  const tool = extractToolName(obj);
  const errText = typeof obj.error === 'string' ? obj.error.trim() : '';
  const termReason = typeof obj.terminationReason === 'string' ? obj.terminationReason.trim() : '';
  const isQuestionTool = tool === 'ask_question' || tool === 'ask_user_question';

  switch (event) {
    case 'SessionStart':
      return { action: 'noop' };
    case 'PreInvocation':
      return { action: 'set', state: 'thinking', task: '反重力正在思考方案…', onlyIfInactive: true };
    case 'UserPromptSubmit':
      return { action: 'set', state: 'thinking', task: '收到新指令，思考方案中…' };
    case 'PreToolUse':
      if (isQuestionTool) {
        return {
          action: 'set',
          state: 'waiting',
          task: clipTask(isAntigravity ? '反重力正在等你确认…' : '正在等你确认操作…'),
        };
      }
      return { action: 'set', state: 'working', task: formatToolTask(tool, { isAntigravity }) };
    case 'PostToolUse':
      if (isAntigravity) {
        if (errText) {
          return { action: 'set', state: 'error', task: clipTask(`反重力工具出错：${tool || errText}`) };
        }
        if (isQuestionTool) {
          return { action: 'set', state: 'thinking', task: '收到回复，继续推进中…' };
        }
        return { action: 'set', state: 'working', task: formatToolTask(tool, { isAntigravity: true }) };
      }
      return { action: 'set', state: 'result', task: '工具执行完成，整理结果中…' };
    case 'PostInvocation':
      return { action: 'set', state: 'result', task: '工具执行完成，正在整理结果…' };
    case 'Notification':
    case 'PermissionRequest':
      return { action: 'set', state: 'waiting', task: '正在等你确认操作…' };
    case 'Stop':
    case 'SubagentStop':
      if (isAntigravity) {
        if (termReason === 'USER_CANCELED') {
          return { action: 'clear' };
        }
        if (termReason === 'ERROR' || termReason === 'MAX_TOKEN_BUDGET_EXCEEDED' || Boolean(errText)) {
          return { action: 'set', state: 'error', task: '反重力本轮执行出错' };
        }
        if (termReason === 'MAX_INVOCATIONS' || termReason === 'MAX_FORCED_INVOCATIONS') {
          return { action: 'set', state: 'waiting', task: '反重力已达步数上限，等你确认' };
        }
        return { action: 'set', state: 'success', task: '反重力本轮任务完成！' };
      }
      return { action: 'set', state: 'success', task: '当前回合已完成！' };
    default:
      return null;
  }
}

export async function resolveCommand(argv, stdinOverride) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const positional = argv.filter((a) => !a.startsWith('--'));
  const antigravity = flags.has('--antigravity');
  const strict = flags.has('--strict');
  const cmd = positional[0];

  if (cmd === 'clear' || cmd === 'idle') {
    return { action: 'clear', antigravity, strict };
  }
  if (cmd && VALID_STATES.has(cmd)) {
    const task = clipTask(positional.slice(1).join(' '));
    return { action: 'set', state: cmd, task, antigravity, strict };
  }
  if (flags.has('--stdin') || !cmd) {
    const raw = stdinOverride !== undefined ? String(stdinOverride) : await readStdinSafe();
    const mapped = mapHookPayload(raw, { antigravity });
    if (mapped) return { ...mapped, antigravity, strict };
  }
  if (antigravity) {
    return { action: 'noop', antigravity: true, strict };
  }
  return { action: 'help', antigravity: false, strict };
}

async function fetchCurrentWorkState(baseUrl, token, fetchImpl) {
  try {
    const res = await fetchImpl(`${baseUrl}/work-status/meta`, {
      method: 'GET',
      headers: { 'X-DSH-Pet-Token': token },
      signal: AbortSignal.timeout(400),
    });
    if (!res.ok) return undefined;
    const data = await res.json();
    return typeof data?.currentState === 'string' || data?.currentState === null ? data.currentState : undefined;
  } catch {
    return undefined;
  }
}

export async function runHook(argv, opts = {}) {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const cmd = await resolveCommand(argv, opts.stdin);
  const antigravityOut = cmd.antigravity ? '{}\n' : '';

  if (cmd.action === 'help') {
    return {
      exitCode: cmd.strict ? 2 : 0,
      stdout: '',
      stderr: '用法: node scripts/agent-hook.mjs <thinking|working|result|waiting|success|error|clear> [任务描述]\n',
    };
  }
  if (cmd.action === 'noop') {
    return { exitCode: 0, stdout: antigravityOut, stderr: '' };
  }

  const runtimeFile = join(dshHome(env), 'dsh-pet', 'standalone-runtime.json');
  if (!existsSync(runtimeFile)) {
    return { exitCode: cmd.strict ? 1 : 0, stdout: cmd.strict ? '' : antigravityOut, stderr: '' };
  }
  let runtime;
  try {
    runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));
  } catch {
    return { exitCode: cmd.strict ? 1 : 0, stdout: cmd.strict ? '' : antigravityOut, stderr: '' };
  }

  const port = Number(runtime?.port);
  const token = typeof runtime?.token === 'string' ? runtime.token : '';
  if (!Number.isInteger(port) || port <= 0 || !token) {
    return { exitCode: cmd.strict ? 1 : 0, stdout: cmd.strict ? '' : antigravityOut, stderr: '' };
  }

  const baseUrl = `http://127.0.0.1:${port}/dsh-pet-7340`;
  let nextTask = cmd.task;

  if (cmd.action === 'set' && cmd.onlyIfInactive) {
    const currentState = await fetchCurrentWorkState(baseUrl, token, fetchImpl);
    if (currentState && ACTIVE_STATES.has(currentState)) {
      return { exitCode: 0, stdout: antigravityOut, stderr: '' };
    }
    if (currentState === 'error') {
      nextTask = '反重力正在排查异常…';
    }
  }

  const timeoutMs = cmd.antigravity ? 800 : 1500;
  try {
    const res = await fetchImpl(`${baseUrl}/work-status`, {
      method: cmd.action === 'clear' ? 'DELETE' : 'POST',
      headers:
        cmd.action === 'clear'
          ? { 'X-DSH-Pet-Token': token }
          : { 'X-DSH-Pet-Token': token, 'Content-Type': 'application/json' },
      body:
        cmd.action === 'clear'
          ? undefined
          : JSON.stringify({ state: cmd.state, ...(nextTask ? { task: nextTask } : {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok && cmd.strict) {
      return { exitCode: 1, stdout: '', stderr: `[agent-hook] HTTP ${res.status}\n` };
    }
  } catch (error) {
    if (cmd.strict) {
      const msg = error instanceof Error ? error.message : String(error);
      return { exitCode: 1, stdout: '', stderr: `[agent-hook] ${msg}\n` };
    }
  }

  return { exitCode: 0, stdout: antigravityOut, stderr: '' };
}

async function main() {
  const result = await runHook(process.argv.slice(2));
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.stdout) process.stdout.write(result.stdout);
  process.exit(result.exitCode);
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return resolve(fileURLToPath(import.meta.url)) === resolve(entry);
  }
}

if (isDirectRun()) {
  void main();
}
