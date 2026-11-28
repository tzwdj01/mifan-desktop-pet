#!/usr/bin/env node
/**
 * 可选安装器：将米饭工作状态 Hook 合并写入 `~/.codex/hooks.json`（绝不修改 `~/.codex/config.toml`）。
 * 说明：米饭桌宠已内置只读 `~/.codex/sessions/` 监听；只有在需要更低延迟或自定义过滤时才需启用此 Hook。
 *
 * 用法：
 *   node scripts/install-codex-hook.mjs [--dry-run] [--uninstall]
 * @module mifan-pet/scripts/install-codex-hook
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const uninstall = args.has('--uninstall');

const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
const hooksFile = join(codexHome, 'hooks.json');
const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), 'agent-hook.mjs');
const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} --stdin`;
const MARKER = 'agent-hook.mjs';

let doc = {};
if (existsSync(hooksFile)) {
  try {
    doc = JSON.parse(readFileSync(hooksFile, 'utf8'));
  } catch (error) {
    console.error(`[install-codex-hook] 无法解析现有 ${hooksFile}:`, error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
if (!doc || typeof doc !== 'object' || Array.isArray(doc)) doc = {};
const hooks = doc.hooks && typeof doc.hooks === 'object' && !Array.isArray(doc.hooks) ? { ...doc.hooks } : {};

for (const eventName of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
  const existingGroups = Array.isArray(hooks[eventName]) ? hooks[eventName] : [];
  const filtered = existingGroups.filter((group) => {
    const list = Array.isArray(group?.hooks) ? group.hooks : [];
    return !list.some((item) => typeof item?.command === 'string' && item.command.includes(MARKER));
  });
  if (!uninstall) {
    const entry = {
      ...(eventName === 'PreToolUse' || eventName === 'PostToolUse' ? { matcher: '.*' } : {}),
      hooks: [{ type: 'command', command, timeout: 5 }],
    };
    filtered.push(entry);
  }
  if (filtered.length > 0) hooks[eventName] = filtered;
  else delete hooks[eventName];
}

const nextDoc = { ...doc, hooks };
const serialized = JSON.stringify(nextDoc, null, 2) + '\n';

if (dryRun) {
  console.log(`[install-codex-hook] dry-run target: ${hooksFile}`);
  console.log(serialized);
  process.exit(0);
}

mkdirSync(dirname(hooksFile), { recursive: true });
writeFileSync(hooksFile, serialized, 'utf8');
console.log(
  uninstall
    ? `[install-codex-hook] 已从 ${hooksFile} 移除米饭 Hook（未改动 config.toml）。`
    : `[install-codex-hook] 已将米饭 Hook 合并写入 ${hooksFile}（未改动 config.toml）。提示：Codex CLI 中需确认信任该 Hook 才会触发。`,
);
