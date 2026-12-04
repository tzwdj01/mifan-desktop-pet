/**
 * 热更新本地状态机与崩溃自动回滚：管理 ~/.dsh/dsh-pet/hot-update/state.json 与 versions/ 目录。
 * 故意只依赖 node:* 与 compareSemver，供不可变引导层（bootstrap.ts）在最小依赖图下直接加载。
 * @module dsh-pet/src/host/hot-update/state
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compareSemver } from '../update-check.ts';

export const HOT_UPDATE_DIR_NAME = 'hot-update';
export const MAX_PENDING_ATTEMPTS = 2;

export interface HotUpdateDiskState {
  activeVersion: string | null;
  previousVersion: string | null;
  lastGoodVersion: string | null;
  pendingVersion: string | null;
  pendingAttempts: number;
  rolledBackVersions: string[];
}

export interface BootTarget {
  mode: 'bundled' | 'overlay';
  entryFile: string;
  packageRoot: string;
  version: string;
  overlayVersion: string | null;
  rolledBackFrom?: string;
}

const DEFAULT_DISK_STATE: HotUpdateDiskState = {
  activeVersion: null,
  previousVersion: null,
  lastGoodVersion: null,
  pendingVersion: null,
  pendingAttempts: 0,
  rolledBackVersions: [],
};

/** 返回热更新根目录（<dshHome>/dsh-pet/hot-update）。 */
export function hotUpdateRoot(dshHome: string): string {
  return join(dshHome, 'dsh-pet', HOT_UPDATE_DIR_NAME);
}

/** 返回指定版本覆写包解包根目录（versions/v<ver>）。 */
export function overlayVersionDir(hotRoot: string, version: string): string {
  const cleaned = version.trim().replace(/^v/i, '');
  return join(hotRoot, 'versions', `v${cleaned}`);
}

function stateFilePath(hotRoot: string): string {
  return join(hotRoot, 'state.json');
}

function normalizeState(raw: unknown): HotUpdateDiskState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_DISK_STATE, rolledBackVersions: [] };
  const r = raw as Record<string, unknown>;
  const asVer = (v: unknown): string | null =>
    typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v.trim()) ? v.trim() : null;
  const rolledBack = Array.isArray(r.rolledBackVersions)
    ? r.rolledBackVersions.map(asVer).filter((v): v is string => v !== null)
    : [];
  const attempts =
    typeof r.pendingAttempts === 'number' && Number.isInteger(r.pendingAttempts) && r.pendingAttempts >= 0
      ? r.pendingAttempts
      : 0;
  return {
    activeVersion: asVer(r.activeVersion),
    previousVersion: asVer(r.previousVersion),
    lastGoodVersion: asVer(r.lastGoodVersion),
    pendingVersion: asVer(r.pendingVersion),
    pendingAttempts: attempts,
    rolledBackVersions: rolledBack,
  };
}

/** 读取磁盘热更状态，文件缺失或损坏时安全回落为空状态。 */
export function readHotUpdateState(hotRoot: string): HotUpdateDiskState {
  try {
    const raw = readFileSync(stateFilePath(hotRoot), 'utf8');
    return normalizeState(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DISK_STATE, rolledBackVersions: [] };
  }
}

/** 原子写入状态文件（临时文件 + rename）。 */
export function writeHotUpdateState(hotRoot: string, state: HotUpdateDiskState): void {
  const target = stateFilePath(hotRoot);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  renameSync(tmp, target);
}

function overlayEntryIfReady(hotRoot: string, version: string | null, bundledVersion: string): string | null {
  if (!version) return null;
  if (compareSemver(version, bundledVersion) <= 0) return null;
  const entry = join(overlayVersionDir(hotRoot, version), 'lib', 'app-core.js');
  return existsSync(entry) ? entry : null;
}

function purgeObsoleteVersions(hotRoot: string, keepVersions: ReadonlySet<string>, bundledVersion?: string): void {
  const versionsDir = join(hotRoot, 'versions');
  if (!existsSync(versionsDir)) return;
  try {
    for (const name of readdirSync(versionsDir)) {
      const ver = name.replace(/^v/i, '');
      const shouldKeep = keepVersions.has(ver) && (!bundledVersion || compareSemver(ver, bundledVersion) > 0);
      if (!shouldKeep) {
        rmSync(join(versionsDir, name), { recursive: true, force: true });
      }
    }
  } catch {
    /* 清理旧热更目录失败不阻断启动 */
  }
}

function cleanupStaging(hotRoot: string): void {
  const stagingDir = join(hotRoot, 'staging');
  if (!existsSync(stagingDir)) return;
  try {
    rmSync(stagingDir, { recursive: true, force: true });
  } catch {
    /* 忽略暂存目录清理异常 */
  }
}

/** 决定本次启动应加载内置包还是热更覆写包，处理升级清理与连续启动失败自动回滚。 */
export function decideBootTarget(options: {
  hotRoot: string;
  bundledRoot: string;
  bundledVersion: string;
}): BootTarget {
  const { hotRoot, bundledRoot, bundledVersion } = options;
  const bundledEntry = join(bundledRoot, 'lib', 'app-core.js');
  const state = readHotUpdateState(hotRoot);

  // 若内置应用本身已手动升级到不低于覆写层的版本，自动清理旧覆写层。
  if (!state.activeVersion || compareSemver(state.activeVersion, bundledVersion) <= 0) {
    if (state.activeVersion || state.previousVersion || state.lastGoodVersion || state.pendingVersion) {
      writeHotUpdateState(hotRoot, { ...DEFAULT_DISK_STATE, rolledBackVersions: state.rolledBackVersions });
    }
    purgeObsoleteVersions(hotRoot, new Set(), bundledVersion);
    return {
      mode: 'bundled',
      entryFile: bundledEntry,
      packageRoot: bundledRoot,
      version: bundledVersion,
      overlayVersion: null,
    };
  }

  const active = state.activeVersion;
  const activeEntry = overlayEntryIfReady(hotRoot, active, bundledVersion);

  // 刚切换的新热更版本：若超出重试次数或入口缺失，自动回滚至 lastGoodVersion 或内置保底。
  if (state.pendingVersion === active) {
    if (state.pendingAttempts >= MAX_PENDING_ATTEMPTS || !activeEntry) {
      return rollbackToSafeTarget(hotRoot, bundledRoot, bundledVersion, active, state);
    }
    writeHotUpdateState(hotRoot, { ...state, pendingAttempts: state.pendingAttempts + 1 });
    return {
      mode: 'overlay',
      entryFile: activeEntry,
      packageRoot: overlayVersionDir(hotRoot, active),
      version: active,
      overlayVersion: active,
    };
  }

  if (!activeEntry) {
    return rollbackToSafeTarget(hotRoot, bundledRoot, bundledVersion, active, state);
  }

  return {
    mode: 'overlay',
    entryFile: activeEntry,
    packageRoot: overlayVersionDir(hotRoot, active),
    version: active,
    overlayVersion: active,
  };
}

function rollbackToSafeTarget(
  hotRoot: string,
  bundledRoot: string,
  bundledVersion: string,
  failedVersion: string,
  state: HotUpdateDiskState,
): BootTarget {
  const rolledBack = state.rolledBackVersions.includes(failedVersion)
    ? state.rolledBackVersions
    : [...state.rolledBackVersions, failedVersion];
  const candidateFallback = state.lastGoodVersion !== failedVersion ? state.lastGoodVersion : null;
  const fallbackEntry = overlayEntryIfReady(hotRoot, candidateFallback, bundledVersion);
  if (candidateFallback && fallbackEntry) {
    writeHotUpdateState(hotRoot, {
      activeVersion: candidateFallback,
      previousVersion: state.previousVersion === failedVersion ? null : state.previousVersion,
      lastGoodVersion: candidateFallback,
      pendingVersion: null,
      pendingAttempts: 0,
      rolledBackVersions: rolledBack,
    });
    return {
      mode: 'overlay',
      entryFile: fallbackEntry,
      packageRoot: overlayVersionDir(hotRoot, candidateFallback),
      version: candidateFallback,
      overlayVersion: candidateFallback,
      rolledBackFrom: failedVersion,
    };
  }

  writeHotUpdateState(hotRoot, {
    activeVersion: null,
    previousVersion: null,
    lastGoodVersion: null,
    pendingVersion: null,
    pendingAttempts: 0,
    rolledBackVersions: rolledBack,
  });
  return {
    mode: 'bundled',
    entryFile: join(bundledRoot, 'lib', 'app-core.js'),
    packageRoot: bundledRoot,
    version: bundledVersion,
    overlayVersion: null,
    rolledBackFrom: failedVersion,
  };
}

/** 覆写层正常加载且应用就绪后调用：清除待验证标记，固化 lastGoodVersion 并清理冗余旧目录。 */
export function markBootHealthy(options: { hotRoot: string; version: string; bundledVersion: string }): void {
  const { hotRoot, version, bundledVersion } = options;
  const state = readHotUpdateState(hotRoot);
  if (state.activeVersion !== version) return;
  if (state.pendingVersion === version || state.pendingAttempts > 0 || state.lastGoodVersion !== version) {
    writeHotUpdateState(hotRoot, {
      ...state,
      lastGoodVersion: version,
      pendingVersion: null,
      pendingAttempts: 0,
    });
  }
  const keep = new Set<string>([version]);
  if (state.previousVersion) keep.add(state.previousVersion);
  purgeObsoleteVersions(hotRoot, keep, bundledVersion);
  cleanupStaging(hotRoot);
}

/** 覆写层启动抛出未捕获错误时立即记录回滚并返回安全回退目标。 */
export function recordBootCrashRollback(options: {
  hotRoot: string;
  failedVersion: string;
  bundledRoot: string;
  bundledVersion: string;
}): BootTarget {
  const state = readHotUpdateState(options.hotRoot);
  return rollbackToSafeTarget(
    options.hotRoot,
    options.bundledRoot,
    options.bundledVersion,
    options.failedVersion,
    state,
  );
}

/** 新版本完整解压校验完毕后写入 state.json，置为待启动验证版本。 */
export function activateStagedOverlay(options: { hotRoot: string; version: string }): void {
  const { hotRoot, version } = options;
  const cleaned = version.trim().replace(/^v/i, '');
  const state = readHotUpdateState(hotRoot);
  const rolledBackVersions = state.rolledBackVersions.filter((v) => v !== cleaned);
  writeHotUpdateState(hotRoot, {
    activeVersion: cleaned,
    previousVersion:
      state.activeVersion && state.activeVersion !== cleaned ? state.activeVersion : state.previousVersion,
    lastGoodVersion: state.lastGoodVersion,
    pendingVersion: cleaned,
    pendingAttempts: 0,
    rolledBackVersions,
  });
}
