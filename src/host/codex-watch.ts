/**
 * 只读监控本机 Codex CLI / ChatGPT App 会话日志（`~/.codex/sessions`），把实时事件映射到桌宠工作状态。
 *
 * 设计约束：
 * 1. 只读 tail `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`，绝不改 `~/.codex/config.toml`（保留用户已配的 notify），
 *    也绝不读取 `~/.codex/auth.json` 或 `~/.cc-switch/` 里的密钥/凭据。
 * 2. 与 `ccswitch` 天然兼容：无论用户在 ccswitch 里切换哪个中转或官方账号，Codex 运行日志都在统一会话目录产出。
 * 3. 启动时先把已有 rollout 文件游标定位到文件末尾，绝不重放历史对话状态；终态（success/error）延时自动清回空闲。
 * @module dsh-pet/src/host/codex-watch
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, join, resolve } from 'node:path';
import type { HostNotifyFrame } from './notify-events.ts';
import {
  TASK_TEXT_MAX,
  type CodexWatchRootStatus,
  type HostWorkStatusState,
  type WorkStatusStore,
} from './work-status.ts';

/** 工具名 → 简短中文动作文案，避免直接暴露过长内部工具名。 */
const TOOL_LABELS: Record<string, string> = {
  exec: 'Codex 正在执行终端命令',
  shell: 'Codex 正在执行终端命令',
  bash: 'Codex 正在执行终端命令',
  run_command: 'Codex 正在执行终端命令',
  apply_patch: 'Codex 正在修改代码文件',
  edit: 'Codex 正在修改代码文件',
  edit_file: 'Codex 正在修改代码文件',
  write_file: 'Codex 正在写入文件',
  read_file: 'Codex 正在读取文件',
  grep: 'Codex 正在检索代码',
  search: 'Codex 正在检索代码',
  find: 'Codex 正在查找文件',
  js: 'Codex 正在运行脚本',
  python: 'Codex 正在运行脚本',
};

/** 映射后的一条 Codex 事件结果。 */
export interface CodexEventMapped {
  /** 映射后的桌宠工作状态档位。 */
  state?: HostWorkStatusState;
  /** 气泡显示的任务文案（已按 TASK_TEXT_MAX 截断）。 */
  task?: string | null;
  /** 需顺手推送的系统通知帧（等待确认 / 完成 / 报错）。 */
  notify?: HostNotifyFrame;
}

/** Codex 监控器装配依赖。 */
export interface CodexWatchDeps {
  /** 工作状态聚合器。 */
  workStatus: Pick<WorkStatusStore, 'setState' | 'setTask' | 'clear' | 'stateOf'>;
  /** 通知 /state 快照刷出工作状态变更。 */
  publishWorkStatus: () => void;
  /** 可选通知帧出口（等待审批 / 任务完成 / 报错时写 sections.notify）。 */
  pushNotifyFrame?: (frame: HostNotifyFrame) => void;
  /** 递增工作状态写入序号。 */
  nextSeq: () => number;
  /** 可选日志出口。 */
  log?: { info?(msg: string): void; warn?(msg: string): void; debug?(msg: string): void };
  /** Codex 数据目录（默认 `process.env.CODEX_HOME || ~/.codex`）。 */
  codexHome?: string;
  /** 多个 Codex 数据目录（会与 `codexHome` 一并监听其 `sessions/`）。 */
  codexHomes?: readonly string[];
  /** 直接指定多个 `sessions/` 根目录（用于多客户端或隔离测试）。 */
  sessionsRoots?: readonly string[];
  /** 轮询间隔（ms，默认 1000）。 */
  pollMs?: number;
  /** 终态（success/error）自动清除延时（ms，默认 15000）。 */
  terminalClearMs?: number;
  /** 进行中状态无后续事件时的防卡死超时（ms，默认 180000）。 */
  staleBusyMs?: number;
  /** 动态开关：返回 false 时仍推进游标但不写状态（用于测试或开关控制）。 */
  enabled?: () => boolean;
  /** 命中有效事件时的遥测回调。 */
  onEvent?: (event: {
    state: HostWorkStatusState;
    task: string | null;
    at: string;
    source: 'watcher';
    file: string;
  }) => void;
  /** 时间源注入（仅供单测）。 */
  now?: () => number;
}

/** Codex 监控遥测状态快照。 */
export interface CodexWatchStatus {
  enabled: boolean;
  watchedRoots: CodexWatchRootStatus[];
  trackedFiles: number;
  lastEventAt: string | null;
  lastEventSource: 'watcher' | null;
  lastState: HostWorkStatusState | null;
  lastTask: string | null;
}

/** Codex 监控器句柄。 */
export interface CodexWatchHandle {
  /** 停止轮询并清理全部定时器。 */
  stop: () => void;
  /** 立即执行一次增量扫描（供测试确定性驱动）。 */
  pollNow: () => void;
  /** 读取当前监听根目录状态与最近事件遥测。 */
  getStatus: () => CodexWatchStatus;
}

/**
 * 解析要去重监听的 Codex `sessions` 根目录列表。
 * 显式传入 `sessionsRoots` / `codexHomes` / `codexHome` 时仅使用调用方指定的目录（保障单测隔离）；
 * 否则默认合并 `CODEX_HOME/sessions`、`~/.codex/sessions` 与环境变量 `DSH_PET_CODEX_SESSIONS_DIRS`。
 */
export function resolveSessionsRoots(opts?: {
  codexHome?: string;
  codexHomes?: readonly string[];
  sessionsRoots?: readonly string[];
  env?: NodeJS.ProcessEnv;
  home?: string;
}): string[] {
  const candidates: string[] = [];
  const push = (dir: string | undefined): void => {
    const trimmed = dir?.trim();
    if (!trimmed) return;
    candidates.push(resolve(trimmed));
  };

  const hasExplicit = Boolean(
    opts?.codexHome?.trim() || (opts?.codexHomes?.length ?? 0) > 0 || (opts?.sessionsRoots?.length ?? 0) > 0,
  );
  if (hasExplicit) {
    for (const root of opts?.sessionsRoots ?? []) push(root);
    for (const homeDir of opts?.codexHomes ?? []) {
      const trimmed = homeDir.trim();
      if (trimmed) push(join(trimmed, 'sessions'));
    }
    if (opts?.codexHome?.trim()) push(join(opts.codexHome.trim(), 'sessions'));
  } else {
    const env = opts?.env ?? process.env;
    const userHome = opts?.home ?? homedir();
    if (env.CODEX_HOME?.trim()) push(join(env.CODEX_HOME.trim(), 'sessions'));
    push(join(userHome, '.codex', 'sessions'));
    const extraDirs = env.DSH_PET_CODEX_SESSIONS_DIRS ?? '';
    for (const entry of extraDirs.split(delimiter)) push(entry);
  }

  return [...new Set(candidates)];
}

/** 将文案压平空白并按 Unicode 码点截断到 TASK_TEXT_MAX 以内。 */
function clipTaskText(raw: string): string {
  const flat = raw.replace(/\s+/g, ' ').trim();
  const points = Array.from(flat);
  return points.length > TASK_TEXT_MAX ? `${points.slice(0, TASK_TEXT_MAX - 1).join('')}…` : flat;
}

/** 截断完成通知正文（最多 120 字符）。 */
function clipNotifySummary(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const flat = raw.replace(/\s+/g, ' ').trim();
  if (!flat) return undefined;
  const points = Array.from(flat);
  return points.length > 120 ? `${points.slice(0, 119).join('')}…` : flat;
}

/** 工具名 → 中文状态描述。 */
function toolTaskLabel(name: unknown): string {
  const raw = typeof name === 'string' ? name.trim() : '';
  if (!raw) return 'Codex 正在调用工具';
  const mapped = TOOL_LABELS[raw] ?? TOOL_LABELS[raw.toLowerCase()];
  if (mapped) return mapped;
  return clipTaskText(`Codex 正在调用 ${raw}`);
}

/**
 * 将 Codex rollout JSONL 的单行记录映射为工作状态与通知帧。
 *
 * @param rawLine - JSONL 单行文本。
 * @returns 映射结果；无关事件或非法行返回 null。
 */
export function mapCodexLine(rawLine: string): CodexEventMapped | null {
  const line = rawLine.trim();
  if (!line) return null;
  let obj: { type?: unknown; payload?: unknown };
  try {
    obj = JSON.parse(line) as { type?: unknown; payload?: unknown };
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const topType = obj.type;
  const payload = obj.payload as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== 'object') return null;
  const pt = payload.type;

  if (topType === 'event_msg') {
    if (pt === 'task_started' || pt === 'user_message') {
      return {
        state: 'thinking',
        task: pt === 'task_started' ? 'Codex 收到新任务，开始思考…' : 'Codex 正在理解你的需求…',
      };
    }
    if (
      pt === 'approval_requested' ||
      pt === 'exec_approval_request' ||
      pt === 'apply_patch_approval_request' ||
      pt === 'request_user_input'
    ) {
      return {
        state: 'waiting',
        task: 'Codex 正在等你确认或回复…',
        notify: { type: 'approval/requested', toolName: 'Codex', reason: '需要你确认操作' },
      };
    }
    if (pt === 'task_complete') {
      const summary = clipNotifySummary(payload.last_agent_message);
      return {
        state: 'success',
        task: 'Codex 已完成当前任务！',
        notify: {
          type: 'session/event',
          event: {
            type: 'turn/end',
            data: {
              reason: { kind: 'completed' },
              ...(summary ? { text: summary } : {}),
            },
          },
        },
      };
    }
    if (pt === 'error' || pt === 'turn_aborted') {
      const errMsg = clipNotifySummary(payload.message ?? payload.reason);
      return {
        state: 'error',
        task: pt === 'turn_aborted' ? 'Codex 已中断当前任务' : 'Codex 执行遇到错误',
        notify: { type: 'host/agent-error', message: errMsg ?? 'Codex 执行遇到错误' },
      };
    }
    return null;
  }

  if (topType === 'response_item') {
    if (pt === 'reasoning') {
      return { state: 'thinking', task: 'Codex 正在深度思考…' };
    }
    if (pt === 'custom_tool_call' || pt === 'function_call') {
      return { state: 'working', task: toolTaskLabel(payload.name) };
    }
    if (pt === 'custom_tool_call_output' || pt === 'function_call_output') {
      return { state: 'result', task: 'Codex 工具完成，整理结果中…' };
    }
  }

  return null;
}

/** 取数字子目录并按降序排（YYYY / MM / DD）。 */
function sortedNumericDirs(dir: string, pattern: RegExp): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a));
  } catch {
    return [];
  }
}

/** 只扫描最近两天日期目录下的 rollout-*.jsonl，避免全历史全盘扫目录。 */
function recentRolloutFiles(sessionsRoot: string): string[] {
  if (!existsSync(sessionsRoot)) return [];
  const files: string[] = [];
  const years = sortedNumericDirs(sessionsRoot, /^\d{4}$/).slice(0, 2);
  let dayCount = 0;
  for (const year of years) {
    const yearDir = join(sessionsRoot, year);
    const months = sortedNumericDirs(yearDir, /^\d{2}$/).slice(0, 2);
    for (const month of months) {
      const monthDir = join(yearDir, month);
      const days = sortedNumericDirs(monthDir, /^\d{2}$/);
      for (const day of days) {
        if (dayCount >= 2) return files;
        dayCount += 1;
        const dayDir = join(monthDir, day);
        try {
          for (const entry of readdirSync(dayDir, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) {
              files.push(join(dayDir, entry.name));
            }
          }
        } catch {
          /* 目录刚被删或暂不可读：忽略 */
        }
      }
    }
  }
  return files;
}

/**
 * 启动 Codex 会话日志只读监控。
 *
 * @param deps - 监控依赖与可选配置。
 * @returns 带 stop 与 pollNow 的控制句柄。
 */
export function startCodexWatch(deps: CodexWatchDeps): CodexWatchHandle {
  const sessionsRoots = resolveSessionsRoots({
    codexHome: deps.codexHome,
    codexHomes: deps.codexHomes,
    sessionsRoots: deps.sessionsRoots,
  });
  const pollMs = Math.max(100, deps.pollMs ?? 1000);
  const terminalClearMs = Math.max(50, deps.terminalClearMs ?? 15000);
  const staleBusyMs = Math.max(1000, deps.staleBusyMs ?? 180000);
  const now = deps.now ?? (() => Date.now());

  const offsets = new Map<string, number>();
  const partials = new Map<string, string>();
  const terminalTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastActiveAt = new Map<string, number>();
  const rootExists = new Map<string, boolean>();
  let lastEventAt: string | null = null;
  let lastEventSource: 'watcher' | null = null;
  let lastState: HostWorkStatusState | null = null;
  let lastTask: string | null = null;
  let stopped = false;

  const isWatchEnabled = (): boolean => (deps.enabled ? deps.enabled() : true);

  const collectRecentFiles = (): string[] => {
    const seen = new Set<string>();
    const files: string[] = [];
    for (const root of sessionsRoots) {
      for (const file of recentRolloutFiles(root)) {
        const canonical = resolve(file);
        if (seen.has(canonical)) continue;
        seen.add(canonical);
        files.push(canonical);
      }
    }
    return files;
  };

  const cancelTerminalClear = (sessionId: string): void => {
    const timer = terminalTimers.get(sessionId);
    if (timer === undefined) return;
    clearTimeout(timer);
    terminalTimers.delete(sessionId);
  };

  const scheduleTerminalClear = (sessionId: string): void => {
    cancelTerminalClear(sessionId);
    const timer = setTimeout(() => {
      terminalTimers.delete(sessionId);
      if (stopped) return;
      const cur = deps.workStatus.stateOf(sessionId);
      if (cur === 'success' || cur === 'error') {
        deps.workStatus.clear(sessionId);
        lastActiveAt.delete(sessionId);
        deps.publishWorkStatus();
        deps.log?.info?.(
          `[codex-watch] transition session=${sessionId.replace(/^codex:/, '')} ${cur}->idle source=watcher reason=terminal-clear`,
        );
      }
    }, terminalClearMs);
    timer.unref?.();
    terminalTimers.set(sessionId, timer);
  };

  // 首扫定位文件尾：历史上遗留的会话绝不在应用启动时重新弹出。
  for (const root of sessionsRoots) {
    rootExists.set(root, existsSync(root));
  }
  for (const file of collectRecentFiles()) {
    try {
      const size = statSync(file).size;
      offsets.set(file, size);
      partials.set(file, '');
    } catch {
      /* 忽略瞬态不可读文件 */
    }
  }
  const rootsLogSummary = sessionsRoots.map((root) => `${root}(exists=${rootExists.get(root) === true})`).join(', ');
  deps.log?.info?.(
    `[codex-watch] started enabled=${isWatchEnabled()} roots=[${rootsLogSummary}] initialFiles=${offsets.size}`,
  );

  const handleMapped = (sessionId: string, mapped: CodexEventMapped, file: string): void => {
    if (!isWatchEnabled()) return;
    if (!mapped.state) return;
    cancelTerminalClear(sessionId);
    const prevState = deps.workStatus.stateOf(sessionId) ?? null;
    const stateChanged = deps.workStatus.setState(sessionId, mapped.state, deps.nextSeq());
    let taskChanged = false;
    if (mapped.task !== undefined) {
      taskChanged = deps.workStatus.setTask(sessionId, mapped.task);
    }
    const eventMs = now();
    lastActiveAt.set(sessionId, eventMs);
    lastEventAt = new Date(eventMs).toISOString();
    lastEventSource = 'watcher';
    lastState = mapped.state;
    if (mapped.task !== undefined) lastTask = mapped.task;
    deps.onEvent?.({ state: mapped.state, task: lastTask, at: lastEventAt, source: 'watcher', file });
    if (stateChanged || taskChanged) {
      deps.publishWorkStatus();
      deps.log?.info?.(
        `[codex-watch] transition session=${basename(file)} ${prevState ?? 'idle'}->${mapped.state} source=watcher`,
      );
    }
    if (stateChanged && mapped.notify && deps.pushNotifyFrame) {
      deps.pushNotifyFrame(mapped.notify);
    }
    if (mapped.state === 'success' || mapped.state === 'error') {
      scheduleTerminalClear(sessionId);
    }
  };

  const readAppended = (file: string): void => {
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      return;
    }
    const isNewFile = !offsets.has(file);
    let offset = offsets.get(file);
    if (offset === undefined) {
      offset = 0;
      partials.set(file, '');
      deps.log?.info?.(`[codex-watch] tailing new rollout file=${basename(file)}`);
    } else if (size < offset) {
      offset = 0;
      partials.set(file, '');
    }
    if (size <= offset) {
      if (isNewFile || size < offset) offsets.set(file, size);
      else offsets.set(file, size);
      return;
    }
    let fd: number;
    try {
      fd = openSync(file, 'r');
    } catch {
      return;
    }
    const chunkBuf = Buffer.allocUnsafe(Math.min(256 * 1024, size - offset));
    let remainder = partials.get(file) ?? '';
    const sessionId = `codex:${basename(file)}`;
    try {
      while (offset < size) {
        const toRead = Math.min(chunkBuf.length, size - offset);
        const bytesRead = readSync(fd, chunkBuf, 0, toRead, offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
        const text = remainder + chunkBuf.subarray(0, bytesRead).toString('utf8');
        const lines = text.split('\n');
        remainder = lines.pop() ?? '';
        for (const line of lines) {
          const mapped = mapCodexLine(line);
          if (mapped) handleMapped(sessionId, mapped, file);
        }
      }
      offsets.set(file, offset);
      partials.set(file, remainder);
    } catch (error) {
      deps.log?.debug?.(`[codex-watch] read error: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  };

  const pollNow = (): void => {
    if (stopped) return;
    for (const root of sessionsRoots) {
      const existsNow = existsSync(root);
      if (existsNow && rootExists.get(root) !== true) {
        deps.log?.info?.(`[codex-watch] root became available: ${root}`);
      }
      rootExists.set(root, existsNow);
    }
    for (const file of collectRecentFiles()) {
      readAppended(file);
    }
    const currentNow = now();
    let clearedAny = false;
    for (const [sessionId, ts] of [...lastActiveAt.entries()]) {
      const state = deps.workStatus.stateOf(sessionId);
      if (!state) {
        lastActiveAt.delete(sessionId);
        continue;
      }
      if (state !== 'success' && state !== 'error' && currentNow - ts >= staleBusyMs) {
        if (deps.workStatus.clear(sessionId)) {
          clearedAny = true;
          deps.log?.info?.(
            `[codex-watch] transition session=${sessionId.replace(/^codex:/, '')} ${state}->idle source=watcher reason=stale-timeout`,
          );
        }
        lastActiveAt.delete(sessionId);
      }
    }
    if (clearedAny) deps.publishWorkStatus();
  };

  const interval = setInterval(pollNow, pollMs);
  interval.unref?.();

  return {
    pollNow,
    getStatus: () => ({
      enabled: !stopped && isWatchEnabled(),
      watchedRoots: sessionsRoots.map((path) => ({ path, exists: existsSync(path) })),
      trackedFiles: offsets.size,
      lastEventAt,
      lastEventSource,
      lastState,
      lastTask,
    }),
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearInterval(interval);
      for (const timer of terminalTimers.values()) clearTimeout(timer);
      terminalTimers.clear();
    },
  };
}
