#!/usr/bin/env node
/**
 * 通用 AI 编程工具工作状态上报脚本（零三方依赖，可直接用于 Codex / Claude / Antigravity Hooks 或 CLI 测试）。
 *
 * 用法：
 *   node scripts/agent-hook.mjs <thinking|working|result|waiting|success|error|clear> [任务描述]
 *   echo '{"hook_event_name":"PreToolUse","tool_name":"Bash"}' | node scripts/agent-hook.mjs --stdin
 *
 * 约定：米饭桌宠未启动或网络超时时静默以退出码 0 结束（加 --strict 时才返回非零码），绝不阻塞编码 Agent 主流程。
 * @module mifan-pet/scripts/agent-hook
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const VALID_STATES = new Set(['thinking', 'working', 'result', 'waiting', 'success', 'error']);
const TASK_MAX = 40;

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

function clipTask(text) {
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return undefined;
  const points = Array.from(flat);
  return points.length > TASK_MAX ? `${points.slice(0, TASK_MAX - 1).join('')}…` : flat;
}

function readStdinSafe() {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    const chunks = [];
    let bytes = 0;
    const timer = setTimeout(() => resolve(Buffer.concat(chunks).toString('utf8')), 300);
    process.stdin.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes <= 65536) chunks.push(chunk);
    });
    process.stdin.once('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.once('error', () => {
      clearTimeout(timer);
      resolve('');
    });
  });
}

function mapHookPayload(raw) {
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const event = String(obj.hook_event_name || obj.event || '');
  const tool = typeof obj.tool_name === 'string' ? obj.tool_name.trim() : '';
  switch (event) {
    case 'UserPromptSubmit':
      return { action: 'set', state: 'thinking', task: '收到新指令，思考方案中…' };
    case 'PreToolUse':
      return { action: 'set', state: 'working', task: clipTask(tool ? `正在调用 ${tool}` : '正在执行操作…') };
    case 'PostToolUse':
      return { action: 'set', state: 'result', task: '工具执行完成，整理结果中…' };
    case 'Notification':
    case 'PermissionRequest':
      return { action: 'set', state: 'waiting', task: '正在等你确认操作…' };
    case 'Stop':
    case 'SubagentStop':
      return { action: 'set', state: 'success', task: '当前回合已完成！' };
    default:
      return null;
  }
}

async function resolveCommand(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const positional = argv.filter((a) => !a.startsWith('--'));
  const cmd = positional[0];
  if (cmd === 'clear' || cmd === 'idle') {
    return { action: 'clear', strict: flags.has('--strict') };
  }
  if (cmd && VALID_STATES.has(cmd)) {
    const task = clipTask(positional.slice(1).join(' '));
    return { action: 'set', state: cmd, task, strict: flags.has('--strict') };
  }
  if (flags.has('--stdin') || !cmd) {
    const raw = await readStdinSafe();
    const mapped = mapHookPayload(raw);
    if (mapped) return { ...mapped, strict: flags.has('--strict') };
  }
  return { action: 'help', strict: flags.has('--strict') };
}

async function main() {
  const cmd = await resolveCommand(process.argv.slice(2));
  if (cmd.action === 'help') {
    console.error('用法: node scripts/agent-hook.mjs <thinking|working|result|waiting|success|error|clear> [任务描述]');
    process.exit(cmd.strict ? 2 : 0);
  }
  const runtimeFile = join(dshHome(), 'dsh-pet', 'standalone-runtime.json');
  if (!existsSync(runtimeFile)) {
    process.exit(cmd.strict ? 1 : 0);
  }
  let runtime;
  try {
    runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));
  } catch {
    process.exit(cmd.strict ? 1 : 0);
  }
  const port = Number(runtime?.port);
  const token = typeof runtime?.token === 'string' ? runtime.token : '';
  if (!Number.isInteger(port) || port <= 0 || !token) {
    process.exit(cmd.strict ? 1 : 0);
  }
  const url = `http://127.0.0.1:${port}/dsh-pet-7340/work-status`;
  try {
    const res = await fetch(url, {
      method: cmd.action === 'clear' ? 'DELETE' : 'POST',
      headers:
        cmd.action === 'clear'
          ? { 'X-DSH-Pet-Token': token }
          : { 'X-DSH-Pet-Token': token, 'Content-Type': 'application/json' },
      body:
        cmd.action === 'clear'
          ? undefined
          : JSON.stringify({ state: cmd.state, ...(cmd.task ? { task: cmd.task } : {}) }),
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok && cmd.strict) {
      console.error(`[agent-hook] HTTP ${res.status}`);
      process.exit(1);
    }
  } catch (error) {
    if (cmd.strict) {
      console.error(`[agent-hook] ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }
}

void main();
