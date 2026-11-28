/**
 * 定时检查更新调度器（桌面渲染端主宠专用）。
 *
 * 启动 15 秒后首次检查，随后按设置小时间隔轮询；支持开关启停、改间隔热重排、
 * 新版本单次提醒去重（`lastNotifiedVersion`）以及跳过已忽略版本号。
 * 必须始终成立：仅依赖注入回调与定时器，不含 DOM/Electron 依赖，便于纯单测覆盖。
 * @module dsh-pet/src/shared/update-scheduler
 */

/** 允许的自动检查更新间隔（小时）。 */
export const ALLOWED_UPDATE_INTERVAL_HOURS = [1, 3, 6, 12, 24] as const;

/** 默认自动检查间隔（小时）。 */
export const DEFAULT_UPDATE_CHECK_INTERVAL_HOURS = 6;

/** 启动后首次自动检查延迟（ms）。 */
export const DEFAULT_UPDATE_STARTUP_DELAY_MS = 15_000;

const ONE_HOUR_MS = 60 * 60 * 1000;

/** 调度器消费的更新结果最小形状。 */
export interface UpdateScheduleCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion?: string;
  hasUpdate: boolean;
  releaseUrl: string;
  publishedAt?: string;
  notes?: string;
  message?: string;
  ignoredVersion?: string;
  ignored?: boolean;
}

/** 自动检查更新开关与频率配置。 */
export interface UpdateScheduleConfig {
  enabled: boolean;
  intervalHours: number;
}

/** 创建更新调度器的依赖注入项。 */
export interface UpdateSchedulerOptions {
  /** 初始启用开关与检查间隔。 */
  config: UpdateScheduleConfig;
  /** 实际向后端发起检查更新请求。 */
  runCheck: (params: { force: boolean; intervalHours: number }) => Promise<UpdateScheduleCheckResult | null>;
  /** 自动检查发现未忽略的全新版本时回调（弹气泡提醒）。 */
  onNotify: (result: UpdateScheduleCheckResult) => void;
  /** 用户点击「忽略此版本」后的持久化回调。 */
  onIgnore?: (version: string) => Promise<void> | void;
  /** 启动首检延迟（ms），默认 15000。 */
  startupDelayMs?: number;
  /** 一小时对应的毫秒数（单测可缩短），默认 3600000。 */
  hourMs?: number;
  /** 可选时钟（单测用）。 */
  now?: () => number;
  /** 可选定时器注入（单测用）。 */
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timerId: ReturnType<typeof setTimeout>) => void;
}

/** 更新调度器控制句柄。 */
export interface UpdateScheduler {
  /** 运行配置热更新：开关关掉立刻停定时器；开着改间隔立即按新间隔重排。 */
  reconfigure: (next: Partial<UpdateScheduleConfig>) => void;
  /** 手动立即检查一次（忽略开关，穿透缓存），完成后按当前开关刷新下一次周期定时。 */
  checkNow: () => Promise<UpdateScheduleCheckResult | null>;
  /** 记住本地忽略版本并回调持久化。 */
  ignore: (version: string) => Promise<void>;
  /** 停止并释放全部定时器。 */
  dispose: () => void;
  /** 读取当前调度状态（便于单测与调试观察）。 */
  snapshot: () => {
    enabled: boolean;
    intervalHours: number;
    hasTimer: boolean;
    lastNotifiedVersion: string | null;
    ignoredVersion: string | null;
  };
}

/** 规范化检查间隔（非法值回落 6 小时）。 */
export function normalizeUpdateIntervalHours(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return ALLOWED_UPDATE_INTERVAL_HOURS.includes(n as (typeof ALLOWED_UPDATE_INTERVAL_HOURS)[number])
    ? n
    : DEFAULT_UPDATE_CHECK_INTERVAL_HOURS;
}

/** 去掉前导 v 并修剪空白。 */
function cleanTag(version: unknown): string {
  return typeof version === 'string' ? version.trim().replace(/^v/i, '') : '';
}

/**
 * 创建自动检查更新调度器。
 *
 * @param options - 初始配置、查询/通知回调与可选时钟定时器。
 * @returns 调度器句柄。
 */
export function createUpdateScheduler(options: UpdateSchedulerOptions): UpdateScheduler {
  const startupDelayMs =
    typeof options.startupDelayMs === 'number' && options.startupDelayMs >= 0
      ? options.startupDelayMs
      : DEFAULT_UPDATE_STARTUP_DELAY_MS;
  const hourMs = typeof options.hourMs === 'number' && options.hourMs > 0 ? options.hourMs : ONE_HOUR_MS;
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer = options.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));

  let enabled = options.config.enabled !== false;
  let intervalHours = normalizeUpdateIntervalHours(options.config.intervalHours);
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let hasAttemptedAutoCheck = false;
  let lastCheckAt = 0;
  let inFlightAuto = false;
  let lastNotifiedVersion: string | null = null;
  let ignoredVersion: string | null = null;

  const clearPendingTimer = (): void => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const scheduleAfter = (delayMs: number): void => {
    clearPendingTimer();
    if (disposed || !enabled) return;
    const bounded = Math.max(0, Math.round(delayMs));
    timerId = setTimer(() => {
      timerId = null;
      void runAutoCheck();
    }, bounded);
  };

  const shouldNotify = (result: UpdateScheduleCheckResult | null): boolean => {
    if (!result || !result.ok || !result.hasUpdate) return false;
    if (result.ignored === true) return false;
    const latest = cleanTag(result.latestVersion);
    if (!latest) return false;
    const serverIgnored = cleanTag(result.ignoredVersion);
    if (ignoredVersion && latest === ignoredVersion) return false;
    if (serverIgnored && latest === serverIgnored) return false;
    if (lastNotifiedVersion && latest === lastNotifiedVersion) return false;
    return true;
  };

  const runAutoCheck = async (): Promise<void> => {
    if (disposed || !enabled || inFlightAuto) return;
    inFlightAuto = true;
    try {
      const result = await options.runCheck({ force: false, intervalHours });
      if (disposed || !enabled) return;
      hasAttemptedAutoCheck = true;
      lastCheckAt = now();
      const serverIgnored = cleanTag(result?.ignoredVersion);
      if (serverIgnored && !ignoredVersion) ignoredVersion = serverIgnored;
      if (shouldNotify(result)) {
        lastNotifiedVersion = cleanTag(result?.latestVersion) || null;
        if (result) options.onNotify(result);
      }
    } catch {
      /* 自动检查网络或解析失败保持静默，留待下个周期再试 */
      hasAttemptedAutoCheck = true;
      lastCheckAt = now();
    } finally {
      inFlightAuto = false;
      if (!disposed && enabled && timerId === null) {
        scheduleAfter(intervalHours * hourMs);
      }
    }
  };

  if (enabled) {
    scheduleAfter(startupDelayMs);
  }

  return {
    reconfigure(next) {
      if (disposed) return;
      const nextEnabled = next.enabled !== undefined ? next.enabled !== false : enabled;
      const nextInterval =
        next.intervalHours !== undefined ? normalizeUpdateIntervalHours(next.intervalHours) : intervalHours;
      const changedEnabled = nextEnabled !== enabled;
      const changedInterval = nextInterval !== intervalHours;
      enabled = nextEnabled;
      intervalHours = nextInterval;

      if (!enabled) {
        clearPendingTimer();
        return;
      }
      if (changedEnabled) {
        if (!hasAttemptedAutoCheck) {
          scheduleAfter(startupDelayMs);
          return;
        }
        const elapsed = lastCheckAt > 0 ? Math.max(0, now() - lastCheckAt) : 0;
        const remaining = lastCheckAt > 0 ? Math.max(0, intervalHours * hourMs - elapsed) : intervalHours * hourMs;
        scheduleAfter(remaining);
        return;
      }
      if (changedInterval && !inFlightAuto) {
        if (!hasAttemptedAutoCheck && timerId !== null) {
          return;
        }
        const elapsed = lastCheckAt > 0 ? Math.max(0, now() - lastCheckAt) : 0;
        const remaining = lastCheckAt > 0 ? Math.max(0, intervalHours * hourMs - elapsed) : intervalHours * hourMs;
        scheduleAfter(remaining);
      }
    },

    async checkNow() {
      if (disposed) return null;
      const result = await options.runCheck({ force: true, intervalHours });
      hasAttemptedAutoCheck = true;
      lastCheckAt = now();
      if (!disposed && enabled) {
        scheduleAfter(intervalHours * hourMs);
      }
      return result;
    },

    async ignore(version) {
      const cleaned = cleanTag(version);
      if (!cleaned) return;
      ignoredVersion = cleaned;
      await options.onIgnore?.(cleaned);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      clearPendingTimer();
    },

    snapshot() {
      return {
        enabled,
        intervalHours,
        hasTimer: timerId !== null,
        lastNotifiedVersion,
        ignoredVersion,
      };
    },
  };
}
