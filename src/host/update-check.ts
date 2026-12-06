/**
 * 应用内检查更新：查询 GitHub Releases 最新版本并与当前版本做语义化比对（带缓存与忽略版本持久化）。
 *
 * 只放后端 Node 层：避免在设置页 HTML（chrome.ts）写死外部 GitHub 域名触发安全单测拦截。
 * 必须始终成立：任何外网错误或超时的异常都收敛成 `{ ok: false, hasUpdate: false }`，绝不抛给路由；
 * 且返回的 `releaseUrl` 严格限制在官方仓库 Releases 页前缀内。
 * @module dsh-pet/src/host/update-check
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BRAND_GITHUB_OWNER, BRAND_GITHUB_REPO, BRAND_PRODUCT_NAME } from '../shared/brand.ts';

/** GitHub 仓库属主。 */
export const GITHUB_OWNER = BRAND_GITHUB_OWNER;

/** GitHub 仓库名。 */
export const GITHUB_REPO = BRAND_GITHUB_REPO;

/** GitHub Releases 最新版本接口。 */
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

/** GitHub Releases 下载主页兜底地址。 */
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

/** 成功查询默认缓存时长（6 小时）。 */
export const DEFAULT_UPDATE_CACHE_MS = 6 * 60 * 60 * 1000;

/** 更新检查接口返回结构。 */
export interface UpdateCheckResult {
  /** 请求是否成功。 */
  ok: boolean;
  /** 本地当前应用版本。 */
  currentVersion: string;
  /** 远端最新版本号（已去掉前导 `v`）。 */
  latestVersion?: string;
  /** 是否有更高版本可更新。 */
  hasUpdate: boolean;
  /** 可点击跳转的安全 Release 页面地址。 */
  releaseUrl: string;
  /** 发布时间（ISO 字符串）。 */
  publishedAt?: string;
  /** 截断后的发布说明摘要。 */
  notes?: string;
  /** 状态提示（失败原因或状态说明）。 */
  message?: string;
  /** 是否命中内存缓存。 */
  cached?: boolean;
  /** 上次检查时间（ISO 字符串）。 */
  lastCheckedAt?: string;
  /** 用户已选择忽略的版本号。 */
  ignoredVersion?: string;
  /** 本次检测到的版本是否已被用户忽略。 */
  ignored?: boolean;
  /** 是否支持应用内增量热更新。 */
  hotUpdateAvailable?: boolean;
  /** 预计需要下载的增量字节数。 */
  hotUpdateBytes?: number;
  /** 不适用增量热更新时的原因说明。 */
  hotUpdateReason?: string;
  /** 热更新管理器当前阶段。 */
  hotUpdatePhase?: string;
}

/** 更新检查器依赖项。 */
export interface UpdateCheckerOptions {
  /** 本包当前版本号（来自 package.json）。 */
  currentVersion: string;
  /** 可注入的 fetch 实现（单测用）。 */
  fetchImpl?: typeof fetch;
  /** 时间源注入（单测用）。 */
  now?: () => number;
  /** 缓存有效期（ms）。 */
  ttlMs?: number;
  /** 可选本地状态文件路径（记录上次检查时间、结果与已忽略版本号）。 */
  stateFile?: string;
}

/** 更新检查器句柄。 */
export interface UpdateChecker {
  /** 检查最新版本；force=true 时跳过缓存强制请求；ttlOverrideMs 可按配置间隔缩短缓存时间。 */
  check: (force?: boolean, ttlOverrideMs?: number) => Promise<UpdateCheckResult>;
  /** 返回最近一次持久化状态（不发起网络请求）。 */
  status?: () => UpdateCheckResult;
  /** 标记某版本号为已忽略，后续同版本（及更旧版本）不再触发提醒。 */
  ignoreVersion?: (version: string) => UpdateCheckResult;
}

interface ParsedSemver {
  core: [number, number, number];
  pre: string[];
}

/** 解析语义化版本号（容错去掉前导 `v`/`V` 与 `+build`）。 */
function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '').split('+', 1)[0];
  if (!cleaned) return null;
  const dash = cleaned.indexOf('-');
  const coreStr = dash >= 0 ? cleaned.slice(0, dash) : cleaned;
  const preStr = dash >= 0 ? cleaned.slice(dash + 1) : '';
  const parts = coreStr.split('.');
  if (parts.length < 1 || parts.length > 3) return null;
  const nums: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < parts.length; i += 1) {
    if (!/^\d+$/.test(parts[i])) return null;
    nums[i] = Number(parts[i]);
  }
  const pre = preStr ? preStr.split('.').filter(Boolean) : [];
  return { core: nums, pre };
}

/**
 * 比较两个语义化版本号。
 *
 * @param a - 版本 A（如 `1.1.0` 或 `v1.1.0`）。
 * @param b - 版本 B。
 * @returns `1` 表示 A > B，`-1` 表示 A < B，`0` 表示相等。
 */
export function compareSemver(a: string, b: string): number {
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

/** 校验 Release URL，只放行官方仓库 `/releases` 前缀，防恶意重定向。 */
function sanitizeReleaseUrl(raw: unknown): string {
  const allowedPrefix = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
  if (typeof raw !== 'string') return RELEASES_PAGE_URL;
  return raw === allowedPrefix || raw.startsWith(`${allowedPrefix}/`) ? raw : RELEASES_PAGE_URL;
}

/** 裁剪发布说明为简短可读文本。 */
function clipNotes(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  const points = Array.from(text);
  return points.length > 400 ? `${points.slice(0, 399).join('')}…` : text;
}

interface PersistedUpdateState {
  lastCheckedAt?: string;
  ignoredVersion?: string;
  lastResult?: UpdateCheckResult;
}

/** 从磁盘读取持久化更新状态；文件缺失或损坏时静默回退空状态。 */
function readPersistedState(stateFile?: string): PersistedUpdateState {
  if (!stateFile) return {};
  try {
    const raw = JSON.parse(readFileSync(stateFile, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const record = raw as Record<string, unknown>;
    const state: PersistedUpdateState = {};
    if (typeof record.lastCheckedAt === 'string' && !Number.isNaN(Date.parse(record.lastCheckedAt))) {
      state.lastCheckedAt = record.lastCheckedAt;
    }
    if (typeof record.ignoredVersion === 'string') {
      const cleaned = record.ignoredVersion.trim().replace(/^v/i, '');
      if (cleaned && parseSemver(cleaned)) state.ignoredVersion = cleaned;
    }
    const last = record.lastResult;
    if (last && typeof last === 'object' && !Array.isArray(last)) {
      const r = last as Record<string, unknown>;
      if (typeof r.ok === 'boolean') {
        state.lastResult = {
          ok: r.ok,
          currentVersion: typeof r.currentVersion === 'string' ? r.currentVersion : '0.0.0',
          ...(typeof r.latestVersion === 'string' ? { latestVersion: r.latestVersion } : {}),
          hasUpdate: r.hasUpdate === true,
          releaseUrl: sanitizeReleaseUrl(r.releaseUrl),
          ...(typeof r.publishedAt === 'string' ? { publishedAt: r.publishedAt } : {}),
          ...(typeof r.notes === 'string' ? { notes: r.notes } : {}),
          ...(typeof r.message === 'string' ? { message: r.message } : {}),
        };
      }
    }
    return state;
  } catch {
    return {};
  }
}

/** 写入更新状态文件；目录不存在时自动建好，写盘异常不阻断主流程。 */
function writePersistedState(stateFile: string | undefined, state: PersistedUpdateState): void {
  if (!stateFile) return;
  try {
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
  } catch {
    /* 持久化状态失败不影响更新检查主流程 */
  }
}

/**
 * 创建带缓存与本地状态持久化的 GitHub Releases 更新检查器。
 *
 * @param options - 本地版本号与可注入依赖。
 * @returns 更新检查器实例。
 */
export function createUpdateChecker(options: UpdateCheckerOptions): UpdateChecker {
  const currentVersion = options.currentVersion.trim().replace(/^v/i, '') || '0.0.0';
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? DEFAULT_UPDATE_CACHE_MS;
  const stateFile = options.stateFile;

  const state: PersistedUpdateState = readPersistedState(stateFile);
  let cachedEntry: { at: number; result: UpdateCheckResult } | null = null;
  if (state.lastResult?.ok && state.lastCheckedAt && state.lastResult.currentVersion === currentVersion) {
    const parsedAt = Date.parse(state.lastCheckedAt);
    const currentNow = now();
    if (!Number.isNaN(parsedAt) && currentNow >= parsedAt && currentNow - parsedAt < ttlMs) {
      cachedEntry = { at: parsedAt, result: state.lastResult };
    }
  }
  let inFlight: Promise<UpdateCheckResult> | null = null;

  const decorateResult = (base: UpdateCheckResult, cached = false): UpdateCheckResult => {
    const recomputedHasUpdate =
      base.ok && base.latestVersion ? compareSemver(base.latestVersion, currentVersion) > 0 : false;
    const ignored = Boolean(
      recomputedHasUpdate &&
      state.ignoredVersion &&
      base.latestVersion &&
      compareSemver(base.latestVersion, state.ignoredVersion) <= 0,
    );
    return {
      ...base,
      currentVersion,
      hasUpdate: recomputedHasUpdate,
      ...(cached ? { cached: true } : {}),
      ...(state.lastCheckedAt ? { lastCheckedAt: state.lastCheckedAt } : {}),
      ...(state.ignoredVersion ? { ignoredVersion: state.ignoredVersion } : {}),
      ...(ignored ? { ignored: true } : {}),
    };
  };

  const recordOutcome = (base: UpdateCheckResult): UpdateCheckResult => {
    state.lastCheckedAt = new Date(now()).toISOString();
    state.lastResult = base;
    if (base.ok) cachedEntry = { at: now(), result: base };
    writePersistedState(stateFile, state);
    return decorateResult(base, false);
  };

  const queryRemote = async (): Promise<UpdateCheckResult> => {
    try {
      const response = await fetchImpl(RELEASES_API_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `${BRAND_PRODUCT_NAME}/${currentVersion}`,
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        const message =
          response.status === 403 || response.status === 429
            ? 'GitHub 接口触发限流，请稍后再试或直接打开发布页'
            : response.status === 404
              ? '仓库暂未发布线上正式版本，请稍后再试或查看发布页'
              : `检查更新失败（HTTP ${response.status}）`;
        return recordOutcome({
          ok: false,
          currentVersion,
          hasUpdate: false,
          releaseUrl: RELEASES_PAGE_URL,
          message,
        });
      }
      const data = (await response.json()) as {
        tag_name?: unknown;
        html_url?: unknown;
        published_at?: unknown;
        body?: unknown;
      } | null;
      const rawTag = typeof data?.tag_name === 'string' ? data.tag_name.trim() : '';
      const latestVersion = rawTag.replace(/^v/i, '');
      if (!latestVersion) {
        return recordOutcome({
          ok: false,
          currentVersion,
          hasUpdate: false,
          releaseUrl: RELEASES_PAGE_URL,
          message: '未从 GitHub 读取到有效版本号',
        });
      }
      const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
      const result: UpdateCheckResult = {
        ok: true,
        currentVersion,
        latestVersion,
        hasUpdate,
        releaseUrl: sanitizeReleaseUrl(data?.html_url),
        ...(typeof data?.published_at === 'string' ? { publishedAt: data.published_at } : {}),
        ...(clipNotes(data?.body) ? { notes: clipNotes(data?.body) } : {}),
      };
      return recordOutcome(result);
    } catch (error) {
      const msg =
        error instanceof Error && error.name === 'TimeoutError' ? '连接 GitHub 超时' : '网络不可达，请稍后重试';
      return recordOutcome({
        ok: false,
        currentVersion,
        hasUpdate: false,
        releaseUrl: RELEASES_PAGE_URL,
        message: msg,
      });
    }
  };

  return {
    async check(force = false, ttlOverrideMs?: number): Promise<UpdateCheckResult> {
      const effectiveTtl =
        typeof ttlOverrideMs === 'number' && Number.isFinite(ttlOverrideMs) && ttlOverrideMs >= 0
          ? Math.min(ttlMs, ttlOverrideMs)
          : ttlMs;
      if (!force && cachedEntry && now() - cachedEntry.at < effectiveTtl) {
        return decorateResult(cachedEntry.result, true);
      }
      if (!inFlight) {
        inFlight = queryRemote().finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },
    status(): UpdateCheckResult {
      if (state.lastResult) return decorateResult(state.lastResult, Boolean(cachedEntry));
      return decorateResult({
        ok: true,
        currentVersion,
        hasUpdate: false,
        releaseUrl: RELEASES_PAGE_URL,
        message: '尚未检查',
      });
    },
    ignoreVersion(version: string): UpdateCheckResult {
      const cleaned = version.trim().replace(/^v/i, '');
      if (cleaned && parseSemver(cleaned)) {
        state.ignoredVersion = cleaned;
        writePersistedState(stateFile, state);
      }
      return state.lastResult
        ? decorateResult(state.lastResult, Boolean(cachedEntry))
        : decorateResult({
            ok: true,
            currentVersion,
            hasUpdate: false,
            releaseUrl: RELEASES_PAGE_URL,
            message: '尚未检查',
          });
    },
  };
}
