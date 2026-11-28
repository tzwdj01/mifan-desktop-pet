#!/usr/bin/env node
/**
 * 米饭桌面宠物（MifanPet）双端打包脚本，薄封装 electron-builder。
 * 支持目标：mac-arm64、mac-x64、mac-all、win-x64、dir。
 * 当打包目标与当前宿主 OS + 架构一致且本机已存在 ~/.dsh/electron 时优先复用本机 Electron；
 * CI 环境（CI=true）或设置了 DSH_PET_ALLOW_ELECTRON_DOWNLOAD=1 时交由 electron-builder 自动下载。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

const TARGET_ARGS = {
  'mac-arm64': ['--mac', 'dmg', 'zip', '--arm64'],
  'mac-x64': ['--mac', 'dmg', 'zip', '--x64'],
  'mac-all': ['--mac', 'dmg', 'zip', '--arm64', '--x64'],
  'win-x64': ['--win', 'nsis', 'zip', '--x64'],
  dir: ['--dir'],
};

const ELECTRON_REL =
  process.platform === 'win32'
    ? 'electron.exe'
    : process.platform === 'darwin'
      ? join('Electron.app', 'Contents', 'MacOS', 'Electron')
      : 'electron';

function defaultTarget() {
  if (process.platform === 'darwin') return process.arch === 'x64' ? 'mac-x64' : 'mac-arm64';
  if (process.platform === 'win32') return 'win-x64';
  return 'dir';
}

function matchesNativeHost(target) {
  if (target === 'dir') return true;
  if (target === 'mac-arm64') return process.platform === 'darwin' && process.arch === 'arm64';
  if (target === 'mac-x64') return process.platform === 'darwin' && process.arch === 'x64';
  if (target === 'win-x64') return process.platform === 'win32' && process.arch === 'x64';
  return false;
}

function resolveElectronDist(target) {
  const allowDownload = process.env.DSH_PET_ALLOW_ELECTRON_DOWNLOAD === '1' || process.env.CI === 'true';
  if (!matchesNativeHost(target)) {
    if (allowDownload) return undefined;
    console.error(
      `[dist] 跨架构/跨平台目标「${target}」需要下载对应 Electron，请设置 DSH_PET_ALLOW_ELECTRON_DOWNLOAD=1。`,
    );
    process.exit(1);
  }
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  const candidates = [
    process.env.DSH_PET_ELECTRON_DIST,
    process.env.DSH_PET_ELECTRON_PATH ? dirname(process.env.DSH_PET_ELECTRON_PATH) : undefined,
    join(dshHome, 'electron'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, ELECTRON_REL))) return dir;
  }
  if (allowDownload) {
    console.warn('[dist] 未找到本机 Electron 解压目录，交由 electron-builder 下载。');
    return undefined;
  }
  console.error(
    '[dist] 找不到本机 Electron 解压目录，请先运行 `npm run ensure:electron` 或设置 DSH_PET_ELECTRON_DIST。',
  );
  process.exit(1);
}

const target = process.argv[2] ?? defaultTarget();
const builderFlags = TARGET_ARGS[target];
if (!builderFlags) {
  console.error(`[dist] 未知目标：${target}，可选：${Object.keys(TARGET_ARGS).join(', ')}`);
  process.exit(2);
}

const electronDist = resolveElectronDist(target);
const env = {
  ...process.env,
  CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY || 'false',
};
if (!process.env.CI) {
  env.ELECTRON_BUILDER_BINARIES_MIRROR =
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/';
  env.ELECTRON_MIRROR = process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';
}
if (electronDist) {
  env.DSH_PET_ELECTRON_DIST = electronDist;
  env.ELECTRON_SKIP_BINARY_DOWNLOAD = '1';
} else {
  delete env.DSH_PET_ELECTRON_DIST;
  delete env.ELECTRON_SKIP_BINARY_DOWNLOAD;
}

console.log(`[dist] target:        ${target} (${builderFlags.join(' ')})`);
console.log(`[dist] electron dist: ${electronDist ?? '(electron-builder download)'}`);
const cli = join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');
const args = [cli, ...builderFlags, '--publish', 'never'];
if (electronDist) args.push(`--config.electronDist=${electronDist}`);
const child = spawn(process.execPath, args, {
  cwd: root,
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 0));
