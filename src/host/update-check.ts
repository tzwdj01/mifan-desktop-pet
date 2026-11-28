/**
 * 应用内检查更新：查询 GitHub Releases 最新版本并与当前版本做语义化比对（带 6 小时内存缓存）。
 *
 * 只放后端 Node 层：避免在设置页 HTML（chrome.ts）写死外部 GitHub 域名触发安全单测拦截。
 * 必须始终成立：任何外网错误或超时的异常都收敛成 `{ ok: false, hasUpdate: false }`，绝不抛给路由；
 * 且返回的 `releaseUrl` 严格限制在官方仓库 Releases 页前缀内。
 * @module dsh-pet/src/host/update-check
 */

/** GitHub 仓库属主。 */
export const GITHUB_OWNER = 'tzwdj01';

/** GitHub 仓库名。 */
export const GITHUB_REPO = 'mifan-desktop-pet';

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
}

/** 更新检查器句柄。 */
export interface UpdateChecker {
  /** 检查最新版本；force=true 时跳过缓存强制请求。 */
  check: (force?: boolean) => Promise<UpdateCheckResult>;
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

/**
 * 创建带内存缓存的 GitHub Releases 更新检查器。
 *
 * @param options - 本地版本号与可注入依赖。
 * @returns 更新检查器实例。
 */
export function createUpdateChecker(options: UpdateCheckerOptions): UpdateChecker {
  const currentVersion = options.currentVersion.trim().replace(/^v/i, '') || '0.0.0';
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? DEFAULT_UPDATE_CACHE_MS;

  let cachedEntry: { at: number; result: UpdateCheckResult } | null = null;
  let inFlight: Promise<UpdateCheckResult> | null = null;

  const queryRemote = async (): Promise<UpdateCheckResult> => {
    try {
      const response = await fetchImpl(RELEASES_API_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `MifanPet/${currentVersion}`,
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        const message =
          response.status === 403 || response.status === 429
            ? 'GitHub 接口触发限流，请稍后再试或直接打开发布页'
            : `检查更新失败（HTTP ${response.status}）`;
        return {
          ok: false,
          currentVersion,
          hasUpdate: false,
          releaseUrl: RELEASES_PAGE_URL,
          message,
        };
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
        return {
          ok: false,
          currentVersion,
          hasUpdate: false,
          releaseUrl: RELEASES_PAGE_URL,
          message: '未从 GitHub 读取到有效版本号',
        };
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
      cachedEntry = { at: now(), result };
      return result;
    } catch (error) {
      const msg =
        error instanceof Error && error.name === 'TimeoutError' ? '连接 GitHub 超时' : '网络不可达，请稍后重试';
      return {
        ok: false,
        currentVersion,
        hasUpdate: false,
        releaseUrl: RELEASES_PAGE_URL,
        message: msg,
      };
    }
  };

  return {
    async check(force = false): Promise<UpdateCheckResult> {
      if (!force && cachedEntry && now() - cachedEntry.at < ttlMs) {
        return { ...cachedEntry.result, cached: true };
      }
      if (!inFlight) {
        inFlight = queryRemote().finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },
  };
}
