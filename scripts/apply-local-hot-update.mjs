/**
 * 本地热更新一键覆写工具（方法 2）：
 * 将当前仓库构建产物（lib/*、runtime/electron-helper/*、assets/*）直接写入
 * `~/.dsh/dsh-pet/hot-update/` 覆写层并更新 `state.json`。
 *
 * 下次重启已安装的 `MifanPet`（macOS / Windows 安装包）时，不可变引导层
 * （`lib/app.js` / `src/app/bootstrap.ts`）会自动加载最新本地代码与素材，无需重新打包/重装；
 * 若新覆写层启动崩溃，`bootstrap.ts` 会自动回滚到 `lastGoodVersion` 或内置基础版本。
 *
 * 用法：
 *   node scripts/apply-local-hot-update.mjs [--no-build] [--version <ver>] [--home <dir>]
 *   node scripts/apply-local-hot-update.mjs --status [--home <dir>]
 *   node scripts/apply-local-hot-update.mjs --clear [--home <dir>]
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOP_LEVEL_CODE_ASSETS = [
  'assets/config.jsonc',
  'assets/logo.png',
  'assets/trayTemplate.png',
  'assets/trayTemplate@2x.png',
  'assets/main-character.png',
];

export const PACK_DIRS = ['webm', 'memes', 'sound', 'fonts', 'pic'];

export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const BRAND_DATA_DIR_NAME = 'dsh-pet';
const HOT_UPDATE_DIR_NAME = 'hot-update';

const DEFAULT_DISK_STATE = {
  activeVersion: null,
  previousVersion: null,
  lastGoodVersion: null,
  pendingVersion: null,
  pendingAttempts: 0,
  rolledBackVersions: [],
};

/** 解析语义化版本号（与 `src/host/update-check.ts` 口径一致）。 */
function parseSemver(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^v/i, '')
    .split('+', 1)[0];
  if (!cleaned) return null;
  const dash = cleaned.indexOf('-');
  const coreStr = dash >= 0 ? cleaned.slice(0, dash) : cleaned;
  const preStr = dash >= 0 ? cleaned.slice(dash + 1) : '';
  const parts = coreStr.split('.');
  if (parts.length < 1 || parts.length > 3) return null;
  const nums = [0, 0, 0];
  for (let i = 0; i < parts.length; i += 1) {
    if (!/^\d+$/.test(parts[i])) return null;
    nums[i] = Number(parts[i]);
  }
  const pre = preStr ? preStr.split('.').filter(Boolean) : [];
  return { core: nums, pre };
}

/** 比较两个语义化版本号：`1` 表示 A > B，`-1` 表示 A < B，`0` 表示相等。 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (let i = 0; i < 3; i += 1) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] > pb.core[i] ? 1 : -1;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

/** 解析用户主数据目录（与 `src/app/bootstrap.ts` 的 `resolveDshHome` 一致）。 */
export function resolveDshHome(customHome) {
  const explicit = typeof customHome === 'string' ? customHome.trim() : '';
  if (explicit) return resolve(explicit);
  const envCustom = process.env.DSH_HOME?.trim();
  if (envCustom) return resolve(envCustom);
  const userHome = process.env.USERPROFILE || process.env.HOME || homedir();
  return join(userHome, '.dsh');
}

/** 返回热更新根目录（`<dshHome>/dsh-pet/hot-update`）。 */
export function hotUpdateRoot(dshHome) {
  return join(dshHome, BRAND_DATA_DIR_NAME, HOT_UPDATE_DIR_NAME);
}

/** 返回指定版本覆写包根目录（`versions/v<ver>`）。 */
export function overlayVersionDir(hotRoot, version) {
  const cleaned = String(version).trim().replace(/^v/i, '');
  return join(hotRoot, 'versions', `v${cleaned}`);
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_DISK_STATE, rolledBackVersions: [] };
  }
  const asVer = (v) => (typeof v === 'string' && SEMVER_RE.test(v.trim()) ? v.trim() : null);
  const rolledBack = Array.isArray(raw.rolledBackVersions)
    ? raw.rolledBackVersions.map(asVer).filter((v) => v !== null)
    : [];
  const attempts =
    typeof raw.pendingAttempts === 'number' && Number.isInteger(raw.pendingAttempts) && raw.pendingAttempts >= 0
      ? raw.pendingAttempts
      : 0;
  return {
    activeVersion: asVer(raw.activeVersion),
    previousVersion: asVer(raw.previousVersion),
    lastGoodVersion: asVer(raw.lastGoodVersion),
    pendingVersion: asVer(raw.pendingVersion),
    pendingAttempts: attempts,
    rolledBackVersions: rolledBack,
  };
}

function stateFilePath(hotRoot) {
  return join(hotRoot, 'state.json');
}

export function readState(hotRoot) {
  try {
    const raw = readFileSync(stateFilePath(hotRoot), 'utf8');
    return normalizeState(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DISK_STATE, rolledBackVersions: [] };
  }
}

export function writeStateAtomic(hotRoot, state) {
  const target = stateFilePath(hotRoot);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, target);
}

function formatLocalStamp(now) {
  const d = now instanceof Date ? now : new Date();
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return [
    pad(d.getFullYear(), 4),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds()),
  ].join('');
}

/**
 * 计算下一次本地覆写版本号：
 * 1. 基于 `baseVersion`（如 `1.3.3`）生成 `<major>.<minor>.<patch + 1>-local.<YYYYMMDDHHMMSS>`；
 *    既严格大于内置版本（`bootstrap.ts` 才加载），又严格小于正式版 `1.3.4`（日后升级正式安装包自动清理）。
 * 2. 若当前已存在 `activeVersion` 或曾回滚过的更高版本号，则严格单调递增，确保每次 apply 必定高于现有状态。
 */
export function computeNextLocalVersion({
  baseVersion,
  activeVersion = null,
  rolledBackVersions = [],
  now = new Date(),
}) {
  const cleanedBase = String(baseVersion ?? '')
    .trim()
    .replace(/^v/i, '')
    .split(/[+-]/, 1)[0];
  const coreMatch = cleanedBase.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!coreMatch) {
    throw new Error(`无效的基础版本号：${JSON.stringify(baseVersion)}`);
  }
  const major = Number(coreMatch[1]);
  const minor = Number(coreMatch[2]);
  const patch = Number(coreMatch[3]);
  const stamp = formatLocalStamp(now);

  let targetCore = [major, minor, patch + 1];
  let candidate = `${targetCore[0]}.${targetCore[1]}.${targetCore[2]}-local.${stamp}`;

  const existing = [activeVersion, ...(Array.isArray(rolledBackVersions) ? rolledBackVersions : [])]
    .map((v) => (typeof v === 'string' ? v.trim().replace(/^v/i, '') : ''))
    .filter((v) => SEMVER_RE.test(v));

  let maxExisting = null;
  for (const v of existing) {
    if (!maxExisting || compareSemver(v, maxExisting) > 0) {
      maxExisting = v;
    }
  }

  for (let guard = 0; guard < 10 && maxExisting && compareSemver(candidate, maxExisting) <= 0; guard += 1) {
    const parsedMax = parseSemver(maxExisting);
    if (!parsedMax) break;
    const sameCore =
      parsedMax.core[0] === targetCore[0] && parsedMax.core[1] === targetCore[1] && parsedMax.core[2] === targetCore[2];

    if (sameCore && parsedMax.pre.length > 0 && parsedMax.pre[0] === 'local' && /^\d+$/.test(parsedMax.pre[1] ?? '')) {
      const stampBig = BigInt(stamp);
      const maxBig = BigInt(parsedMax.pre[1]);
      const nextNum = (maxBig >= stampBig ? maxBig : stampBig) + 1n;
      candidate = `${targetCore[0]}.${targetCore[1]}.${targetCore[2]}-local.${nextNum.toString()}`;
    } else {
      targetCore = [parsedMax.core[0], parsedMax.core[1], parsedMax.core[2] + 1];
      candidate = `${targetCore[0]}.${targetCore[1]}.${targetCore[2]}-local.${stamp}`;
    }
  }

  if (!SEMVER_RE.test(candidate) || compareSemver(candidate, cleanedBase) <= 0) {
    throw new Error(`无法生成有效的本地热更新版本号（candidate=${candidate}, base=${cleanedBase}）`);
  }
  return candidate;
}

function isIncludedLibFile(relPosix) {
  if (relPosix === 'lib/app.js' || relPosix === 'lib/app.js.map') return false;
  if (relPosix.startsWith('lib/types/') || relPosix.endsWith('.map') || relPosix.endsWith('.d.ts')) return false;
  return true;
}

function copyTree(srcDir, dstDir, relPrefix, stats, filterFn) {
  if (!existsSync(srcDir)) return;
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const relPath = relPrefix ? posix.join(relPrefix, entry.name) : entry.name;
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      if (relPath === 'lib/types') continue;
      copyTree(srcPath, dstPath, relPath, stats, filterFn);
    } else if (entry.isFile()) {
      if (filterFn && !filterFn(relPath)) continue;
      mkdirSync(dirname(dstPath), { recursive: true });
      copyFileSync(srcPath, dstPath);
      const size = statSync(srcPath).size;
      stats.fileCount += 1;
      stats.totalBytes += size;
      if (relPath.startsWith('assets/webm/') && relPath.endsWith('.webm')) stats.webmCount += 1;
      if (relPath.startsWith('assets/memes/') && relPath.endsWith('.png')) stats.memeCount += 1;
    }
  }
}

function pruneObsoleteVersions(hotRoot, keepSet) {
  const versionsDir = join(hotRoot, 'versions');
  if (!existsSync(versionsDir)) return;
  try {
    for (const entry of readdirSync(versionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const ver = entry.name.replace(/^v/i, '');
      if (!keepSet.has(ver)) {
        try {
          rmSync(join(versionsDir, entry.name), { recursive: true, force: true });
        } catch {
          // 忽略正在运行中可能被锁定的旧目录
        }
      }
    }
  } catch {
    // 忽略目录列举异常
  }
}

function runNpmBuild(root) {
  const result =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm.cmd run build'], { cwd: root, stdio: 'inherit' })
      : spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`npm run build 失败，退出码：${String(result.status)}`);
  }
}

/**
 * 将本地构建与素材写入 `<dshHome>/dsh-pet/hot-update/` 并激活待验证覆写版本。
 */
export function applyLocalHotUpdate(options = {}) {
  const root = options.root ? resolve(options.root) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const dshHome = resolveDshHome(options.home);
  const skipBuild = Boolean(options.skipBuild);
  const now = options.now ?? new Date();

  const pkgPath = join(root, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(`未找到 package.json：${pkgPath}`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const baseVersion = String(pkg.version ?? '').trim();
  if (!baseVersion) {
    throw new Error('package.json 缺少有效的 version 字段');
  }

  if (!skipBuild) {
    runNpmBuild(root);
  }

  const appCorePath = join(root, 'lib', 'app-core.js');
  if (!existsSync(appCorePath)) {
    throw new Error(`缺少构建产物 ${appCorePath}；请先执行 npm run build（或去掉 --no-build）`);
  }
  const configPath = join(root, 'assets', 'config.jsonc');
  if (!existsSync(configPath)) {
    throw new Error(`缺少默认配置 ${configPath}`);
  }

  const hotRoot = hotUpdateRoot(dshHome);
  const prev = readState(hotRoot);

  let targetVersion;
  if (options.version) {
    const cleaned = String(options.version).trim().replace(/^v/i, '');
    if (!SEMVER_RE.test(cleaned)) {
      throw new Error(`--version 必须是合法语义化版本（如 1.3.4-local.1），收到：${JSON.stringify(options.version)}`);
    }
    if (compareSemver(cleaned, baseVersion) <= 0) {
      throw new Error(`--version (${cleaned}) 必须严格大于内置版本 (${baseVersion})，否则引导层会忽略覆写包。`);
    }
    targetVersion = cleaned;
  } else {
    targetVersion = computeNextLocalVersion({
      baseVersion,
      activeVersion: prev.activeVersion,
      rolledBackVersions: prev.rolledBackVersions,
      now,
    });
  }

  const stagingDir = join(hotRoot, 'staging', `v${targetVersion}-${process.pid}-${Date.now()}`);
  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(stagingDir, { recursive: true });

  const stats = { fileCount: 0, totalBytes: 0, webmCount: 0, memeCount: 0 };

  try {
    // 1. 写入覆写后的 package.json（确保 UI 与健康检查识别为新版本）
    const overlayPkg = `${JSON.stringify({ ...pkg, version: targetVersion }, null, 2)}\n`;
    writeFileSync(join(stagingDir, 'package.json'), overlayPkg, 'utf8');
    stats.fileCount += 1;
    stats.totalBytes += Buffer.byteLength(overlayPkg, 'utf8');

    // 2. lib/**（排除固定引导层 lib/app.js 及调试映射/类型声明）
    copyTree(join(root, 'lib'), join(stagingDir, 'lib'), 'lib', stats, isIncludedLibFile);

    // 3. runtime/electron-helper/**
    copyTree(
      join(root, 'runtime', 'electron-helper'),
      join(stagingDir, 'runtime', 'electron-helper'),
      'runtime/electron-helper',
      stats,
    );

    // 4. 顶层配置与图标
    for (const relPath of TOP_LEVEL_CODE_ASSETS) {
      const srcPath = join(root, relPath);
      if (!existsSync(srcPath)) continue;
      const dstPath = join(stagingDir, relPath);
      mkdirSync(dirname(dstPath), { recursive: true });
      copyFileSync(srcPath, dstPath);
      stats.fileCount += 1;
      stats.totalBytes += statSync(srcPath).size;
    }

    // 5. 动画、表情包、音效、字体等素材目录
    for (const packDir of PACK_DIRS) {
      copyTree(join(root, 'assets', packDir), join(stagingDir, 'assets', packDir), `assets/${packDir}`, stats);
    }

    if (!existsSync(join(stagingDir, 'lib', 'app-core.js'))) {
      throw new Error('暂存覆写包缺少 lib/app-core.js');
    }

    const targetDir = overlayVersionDir(hotRoot, targetVersion);
    mkdirSync(join(hotRoot, 'versions'), { recursive: true });
    rmSync(targetDir, { recursive: true, force: true });
    renameSync(stagingDir, targetDir);

    const nextState = {
      activeVersion: targetVersion,
      previousVersion:
        prev.activeVersion && prev.activeVersion !== targetVersion ? prev.activeVersion : prev.previousVersion,
      lastGoodVersion: prev.lastGoodVersion,
      pendingVersion: targetVersion,
      pendingAttempts: 0,
      rolledBackVersions: prev.rolledBackVersions.filter((v) => v !== targetVersion),
    };
    writeStateAtomic(hotRoot, nextState);

    const keep = new Set([targetVersion]);
    if (nextState.previousVersion) keep.add(nextState.previousVersion);
    if (nextState.lastGoodVersion) keep.add(nextState.lastGoodVersion);
    pruneObsoleteVersions(hotRoot, keep);

    return {
      version: targetVersion,
      baseVersion,
      dshHome,
      hotRoot,
      targetDir,
      fileCount: stats.fileCount,
      totalBytes: stats.totalBytes,
      webmCount: stats.webmCount,
      memeCount: stats.memeCount,
      state: nextState,
    };
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

/** 读取当前本地热更新覆写状态。 */
export function readLocalHotUpdateStatus(options = {}) {
  const dshHome = resolveDshHome(options.home);
  const hotRoot = hotUpdateRoot(dshHome);
  const stateExists = existsSync(stateFilePath(hotRoot));
  const state = readState(hotRoot);
  const versionsDir = join(hotRoot, 'versions');
  let versions = [];
  if (existsSync(versionsDir)) {
    versions = readdirSync(versionsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  }
  return { dshHome, hotRoot, stateExists, state, versions };
}

/** 清除本地热更新覆写状态与版本目录，让已安装应用退回内置基础包。 */
export function clearLocalHotUpdate(options = {}) {
  const dshHome = resolveDshHome(options.home);
  const hotRoot = hotUpdateRoot(dshHome);
  const warnings = [];

  if (existsSync(hotRoot) || existsSync(stateFilePath(hotRoot))) {
    writeStateAtomic(hotRoot, { ...DEFAULT_DISK_STATE, rolledBackVersions: [] });
  }

  for (const sub of ['versions', 'staging']) {
    const dir = join(hotRoot, sub);
    if (!existsSync(dir)) continue;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      warnings.push(`无法立即删除 ${dir}（可能应用正在运行锁定文件，下次启动会自动清理）：${error.message}`);
    }
  }

  return { dshHome, hotRoot, cleared: true, warnings };
}

export function parseCliArgs(argv) {
  const parsed = {
    mode: 'apply',
    skipBuild: false,
    version: '',
    home: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-build') {
      parsed.skipBuild = true;
    } else if (arg === '--status') {
      parsed.mode = 'status';
    } else if (arg === '--clear') {
      parsed.mode = 'clear';
    } else if (arg === '-h' || arg === '--help') {
      parsed.help = true;
    } else if (arg === '--version' || arg.startsWith('--version=')) {
      const val = arg === '--version' ? argv[++i] : arg.slice('--version='.length);
      if (!val) throw new Error('--version 缺少版本号参数');
      parsed.version = val;
    } else if (arg === '--home' || arg.startsWith('--home=')) {
      const val = arg === '--home' ? argv[++i] : arg.slice('--home='.length);
      if (!val) throw new Error('--home 缺少目录路径参数');
      parsed.home = val;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return parsed;
}

const USAGE = `本地热更新覆写工具（让已安装的 MifanPet 免重装立即加载本地代码与素材）

用法：
  npm run hot-update:apply [-- --no-build] [-- --version <ver>] [-- --home <dir>]
  npm run hot-update:status [-- --home <dir>]
  npm run hot-update:clear [-- --home <dir>]
`;

function isMainModule() {
  if (!process.argv[1]) return false;
  const a = resolve(process.argv[1]);
  const b = resolve(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (isMainModule()) {
  try {
    const cli = parseCliArgs(process.argv.slice(2));
    if (cli.help) {
      console.log(USAGE);
      process.exit(0);
    }
    if (cli.mode === 'status') {
      const st = readLocalHotUpdateStatus({ home: cli.home || undefined });
      console.log(`[hot-update] home: ${st.dshHome}`);
      console.log(`[hot-update] root: ${st.hotRoot}`);
      console.log(`[hot-update] stateExists: ${String(st.stateExists)}`);
      console.log(`[hot-update] versions: ${st.versions.length > 0 ? st.versions.join(', ') : '(无)'}`);
      console.log(`[hot-update] state: ${JSON.stringify(st.state)}`);
    } else if (cli.mode === 'clear') {
      const res = clearLocalHotUpdate({ home: cli.home || undefined });
      console.log(`[hot-update] 已重置本地热更新覆写（state.json 已清空）：${res.hotRoot}`);
      for (const warn of res.warnings) {
        console.warn(`[hot-update] 警告：${warn}`);
      }
      console.log('[hot-update] 下次重启 MifanPet 将回落至安装包内置版本。');
    } else {
      const res = applyLocalHotUpdate({
        home: cli.home || undefined,
        version: cli.version || undefined,
        skipBuild: cli.skipBuild,
      });
      const mb = (res.totalBytes / 1024 / 1024).toFixed(2);
      console.log(`[hot-update] 已应用本地热更新覆写 v${res.version}（基于仓库 v${res.baseVersion}）`);
      console.log(`[hot-update] 覆写目录：${res.targetDir}`);
      console.log(
        `[hot-update] 文件数：${res.fileCount}（动画 ${res.webmCount} 个 / 表情包 ${res.memeCount} 张 / 合计 ${mb} MB）`,
      );
      console.log(`[hot-update] 状态文件：${join(res.hotRoot, 'state.json')}`);
      console.log('[hot-update] 若 MifanPet 正在运行，退出后重新打开即可立即生效（无需重装安装包）。');
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`[hot-update] 错误：${msg}`);
    process.exit(error instanceof Error && msg.startsWith('未知参数') ? 2 : 1);
  }
}
