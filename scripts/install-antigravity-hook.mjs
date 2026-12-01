#!/usr/bin/env node
/**
 * 将米饭桌宠工作状态 Hook 合并写入 Antigravity 全局 `~/.gemini/config/hooks.json`。
 * 说明：刻意不挂接 `PreToolUse`，避免干扰 Antigravity 原有的权限审批策略；改用 `PreInvocation` +
 *       `PostToolUse` + `PostInvocation` + `Stop` 完整覆盖工作状态生命周期。
 *
 * 用法：
 *   node scripts/install-antigravity-hook.mjs [--dry-run] [--uninstall] [--target <path>]
 * @module mifan-pet/scripts/install-antigravity-hook
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOOK_NAME = 'mifan-pet-work-status';

export function buildHookCommand(execPath = process.execPath) {
  const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), 'agent-hook.mjs');
  return `${JSON.stringify(execPath)} ${JSON.stringify(scriptPath)} --stdin --antigravity`;
}

export function buildAntigravityHooksDoc(existingDoc = {}, opts = {}) {
  const doc = existingDoc && typeof existingDoc === 'object' && !Array.isArray(existingDoc) ? { ...existingDoc } : {};
  if (opts.uninstall) {
    delete doc[HOOK_NAME];
    return doc;
  }
  const command = opts.command ?? buildHookCommand();
  const handler = { type: 'command', command, timeout: 3 };
  doc[HOOK_NAME] = {
    enabled: true,
    PreInvocation: [handler],
    PostToolUse: [{ matcher: '', hooks: [handler] }],
    PostInvocation: [handler],
    Stop: [handler],
  };
  return doc;
}

export function resolveDefaultTarget(env = process.env) {
  return join(env.ANTIGRAVITY_CONFIG_DIR || join(homedir(), '.gemini', 'config'), 'hooks.json');
}

function formatBackupStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function parseInstallArgs(argv, env = process.env) {
  let dryRun = false;
  let uninstall = false;
  let target = resolveDefaultTarget(env);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--uninstall') {
      uninstall = true;
    } else if (arg === '--target') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('参数 --target 缺少文件路径');
      }
      target = resolve(next);
      i += 1;
    } else if (arg.startsWith('--target=')) {
      const value = arg.slice('--target='.length);
      if (!value) throw new Error('参数 --target= 缺少文件路径');
      target = resolve(value);
    }
  }
  return { dryRun, uninstall, target };
}

function runCli(argv = process.argv.slice(2)) {
  let parsedArgs;
  try {
    parsedArgs = parseInstallArgs(argv);
  } catch (error) {
    console.error(`[install-antigravity-hook] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }

  const { dryRun, uninstall, target } = parsedArgs;
  let doc = {};
  if (existsSync(target)) {
    let raw;
    try {
      raw = JSON.parse(readFileSync(target, 'utf8'));
    } catch (error) {
      console.error(
        `[install-antigravity-hook] 无法解析现有 ${target}: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exit(1);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      console.error(`[install-antigravity-hook] 现有 ${target} 根节点必须是 JSON 对象`);
      process.exit(1);
    }
    doc = raw;
  }

  const nextDoc = buildAntigravityHooksDoc(doc, { uninstall });
  const serialized = `${JSON.stringify(nextDoc, null, 2)}\n`;

  if (dryRun) {
    console.error(`[install-antigravity-hook] dry-run target: ${target}`);
    process.stdout.write(serialized);
    return;
  }

  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target)) {
    const backupPath = `${target}.bak.${formatBackupStamp()}`;
    copyFileSync(target, backupPath);
    console.log(`[install-antigravity-hook] 已备份原配置到 ${backupPath}`);
  }
  writeFileSync(target, serialized, 'utf8');
  console.log(
    uninstall
      ? `[install-antigravity-hook] 已从 ${target} 移除 ${HOOK_NAME}。`
      : `[install-antigravity-hook] 已将 ${HOOK_NAME} 合并写入 ${target}。`,
  );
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
  runCli();
}
