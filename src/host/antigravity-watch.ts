/**
 * 只读监控本机 Antigravity 会话日志（`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`），
 * 把实时事件映射到桌宠工作状态。
 *
 * 设计约束：
 * 1. 纯只读尾随，绝不修改 Antigravity 任何配置或会话文件，绝不读取密钥/凭据。
 * 2. 启动时先把已有日志游标定位到文件末尾，绝不重放历史对话状态；终态（success/error）延时自动清回空闲。
 * 3. 与 Codex 监听天然共存：`WorkStatusStore` 按会话隔离并依优先级聚合。
 * @module dsh-pet/src/host/antigravity-watch
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import type { HostNotifyFrame } from './notify-events.ts';
import {
  TASK_TEXT_MAX,
  type CodexWatchRootStatus,
  type HostWorkStatusState,
  type WorkStatusStore,
} from './work-status.ts';

/** 工具名 → 简短中文动作文案，避免暴露过长内部工具名。 */
const TOOL_LABELS: Record<string, string> = {
  run_command: 'Antigravity 正在执行终端命令',
  edit_file: 'Antigravity 正在修改代码文件',
  write_file: 'Antigravity 正在写入文件',
  read_file: 'Antigravity 正在读取文件',
  search_web: 'Antigravity 正在联网检索资料',
  invoke_subagent: 'Antigravity 正在委派子代理协作',
  send_message: 'Antigravity 正在同步代理消息',
  swarm: 'Antigravity 正在调度多代理协同',
  run_workflow: 'Antigravity 正在运行工作流',
  enter_plan_mode: 'Antigravity 正在规划方案',
  exit_plan_mode: 'Antigravity 正在确认执行方案',
  update_steps: 'Antigravity 正在更新任务进度',
  update_focus: 'Antigravity 正在推进当前步骤',
};

/** 映射后的一条 Antigravity 事件结果。 */
export interface AntigravityEventMapped {
  /** 映射后的桌宠工作状态档位。 */
  state?: HostWorkStatusState;
  /** 气泡显示的任务文案（已按 TASK_TEXT_MAX 截断）。 */
  task?: string | null;
  /** 需顺手推送的系统通知帧（等待确认 / 完成 / 报错）。 */
  notify?: HostNotifyFrame;
}

/** Antigravity 监控器装配依赖。 */
export interface AntigravityWatchDeps {
  /** 工作状态聚合器。 */
  workStatus: Pick<WorkStatusStore, 'setState' | 'setTask' | 'clear' | 'stateOf'>;
  /** 通知 /state 快照刷出工作状态变更。 */
  publishWorkStatus: () => void;
  /** 可选通知帧出口（等待确认 / 完成 / 报错时写 sections.notify）。 */
  pushNotifyFrame?: (frame: HostNotifyFrame) => void;
  /** 递增工作状态写入序号。 */
  nextSeq: () => number;
  /** 可选日志出口。 */
  log?: { info?(msg: string): void; warn?(msg: string): void; debug?(msg: string): void };
  /** 直接指定多个 brain 根目录（用于隔离测试）。 */
  brainRoots?: readonly string[];
  /** 轮询文件追加间隔（ms，默认 1000）。 */
  pollMs?: number;
  /** 全目录重扫间隔（ms，默认 3000）。 */
  dirScanMs?: number;
  /** 启动扫描仅追踪最近活跃窗口内的会话（ms，默认 24h）。 */
  recentWindowMs?: number;
  /** 最多同时追踪的会话日志文件数（默认 24）。 */
  maxTrackedFiles?: number;
  /** 终态（success/error）自动清除延时（ms，默认 15000）。 */
  terminalClearMs?: number;
  /** 进行中状态无后续事件时的防卡死超时（ms，默认 180000）。 */
  staleBusyMs?: number;
  /** 动态开关：返回 false 时仍推进游标并清空已驻留的 Antigravity 状态。 */
  enabled?: () => boolean;
  /** 命中有效事件时的遥测回调。 */
  onEvent?: (event: {
    state: HostWorkStatusState;
    task: string | null;
    at: string;
    source: 'antigravity-watcher';
    file: string;
  }) => void;
  /** 时间源注入（仅供单测）。 */
  now?: () => number;
}

/** Antigravity 监控遥测状态快照。 */
export interface AntigravityWatchStatus {
  enabled: boolean;
  watchedRoots: CodexWatchRootStatus[];
  trackedFiles: number;
  lastEventAt: string | null;
  lastEventSource: 'antigravity-watcher' | null;
  lastState: HostWorkStatusState | null;
  lastTask: string | null;
}

/** Antigravity 监控器句柄。 */
export interface AntigravityWatchHandle {
  /** 停止轮询并清理全部定时器。 */
  stop: () => void;
  /** 立即执行一次重扫与增量读取（供测试确定性驱动）。 */
  pollNow: () => void;
  /** 读取当前监听根目录状态与最近事件遥测。 */
  getStatus: () => AntigravityWatchStatus;
}

/** 解析要去重监听的 Antigravity `brain` 根目录列表。 */
export function resolveAntigravityBrainRoots(opts?: {
  brainRoots?: readonly string[];
  env?: NodeJS.ProcessEnv;
  home?: string;
}): string[] {
  const candidates: string[] = [];
  const push = (dir: string | undefined): void => {
    const trimmed = dir?.trim();
    if (!trimmed) return;
    candidates.push(resolve(trimmed));
  };

  if ((opts?.brainRoots?.length ?? 0) > 0) {
    for (const root of opts?.brainRoots ?? []) push(root);
    return [...new Set(candidates)];
  }

  const env = opts?.env ?? process.env;
  const userHome = opts?.home ?? homedir();
  const extraDirs = `${env.DSH_PET_ANTIGRAVITY_BRAIN_DIRS ?? ''}${delimiter}${env.ANTIGRAVITY_BRAIN_DIRS ?? ''}`;
  for (const entry of extraDirs.split(delimiter)) push(entry);

  push(join(userHome, '.gemini', 'antigravity', 'brain'));
  push(join(userHome, '.gemini', 'antigravity-cli', 'brain'));
  push(join(userHome, '.gemini', 'antigravity-ide', 'brain'));

  return [...new Set(candidates)];
}

/** 将文案压平空白并按 Unicode 码点截断到 TASK_TEXT_MAX 以内。 */
function clipTaskText(raw: string): string {
  const flat = raw.replace(/\s+/g, ' ').trim();
  const points = Array.from(flat);
  return points.length > TASK_TEXT_MAX ? `${points.slice(0, TASK_TEXT_MAX - 1).join('')}…` : flat;
}

/** 截断完成/错误通知正文（最多 120 字符）。 */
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
  if (!raw) return 'Antigravity 正在调用工具';
  const mapped = TOOL_LABELS[raw] ?? TOOL_LABELS[raw.toLowerCase()];
  if (mapped) return mapped;
  return clipTaskText(`Antigravity 正在调用 ${raw}`);
}

/**
 * 将 Antigravity `transcript.jsonl` 的单行记录映射为工作状态与通知帧。
 */
export function mapAntigravityLine(rawLine: string): AntigravityEventMapped | null {
  const line = rawLine.trim();
  if (!line) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const stepType = typeof obj.type === 'string' ? obj.type : '';
  const status = typeof obj.status === 'string' ? obj.status : '';
  const errSummary = clipNotifySummary(obj.error);
  const contentSummary = clipNotifySummary(obj.content);

  if (stepType === 'USER_INPUT') {
    return {
      state: 'thinking',
      task: 'Antigravity 收到新消息，开始思考…',
    };
  }

  if (stepType === 'PLANNER_RESPONSE') {
    if (status === 'ERROR' || errSummary) {
      return {
        state: 'error',
        task: 'Antigravity 执行遇到错误',
        notify: { type: 'host/agent-error', message: errSummary ?? 'Antigravity 执行遇到错误' },
      };
    }

    const toolCalls = Array.isArray(obj.tool_calls)
      ? (obj.tool_calls as Array<{ name?: unknown }>).filter((t) => t && typeof t === 'object')
      : [];
    if (toolCalls.length > 0) {
      const names = toolCalls.map((t) => (typeof t.name === 'string' ? t.name : ''));
      if (names.includes('ask_question')) {
        return {
          state: 'waiting',
          task: 'Antigravity 正在等你回答问题…',
          notify: { type: 'approval/requested', toolName: 'Antigravity', reason: '需要你确认或选择' },
        };
      }
      return {
        state: 'working',
        task: toolTaskLabel(names[0]),
      };
    }

    if (status === 'DONE' && contentSummary) {
      return {
        state: 'success',
        task: 'Antigravity 已完成当前回复！',
        notify: {
          type: 'session/event',
          event: {
            type: 'turn/end',
            data: {
              reason: { kind: 'completed' },
              text: contentSummary,
            },
          },
        },
      };
    }

    if (status === 'RUNNING' || (typeof obj.thinking === 'string' && obj.thinking.trim() !== '')) {
      return {
        state: 'thinking',
        task: 'Antigravity 正在深度思考…',
      };
    }
    return null;
  }

  if (stepType === 'GENERIC') {
    if (status === 'ERROR' || errSummary) {
      return {
        state: 'error',
        task: 'Antigravity 工具执行出错',
        notify: { type: 'host/agent-error', message: errSummary ?? 'Antigravity 工具执行出错' },
      };
    }
    if (status === 'RUNNING') {
      return {
        state: 'working',
        task: 'Antigravity 正在等待工具完成…',
      };
    }
    if (status === 'DONE') {
      return {
        state: 'result',
        task: 'Antigravity 工具完成，整理结果中…',
      };
    }
    return null;
  }

  if (stepType === 'SYSTEM_MESSAGE') {
    if (status === 'ERROR' || errSummary) {
      return {
        state: 'error',
        task: 'Antigravity 运行异常',
        notify: { type: 'host/agent-error', message: errSummary ?? 'Antigravity 运行异常' },
      };
    }
    return null;
  }

  return null;
}

interface DiscoveredTranscript {
  convDir: string;
  convId: string;
  file: string;
  mtimeMs: number;
  size: number;
}

/** 扫描指定 brain 根目录下的会话 `transcript.jsonl` 文件。 */
function scanTranscriptsInRoot(brainRoot: string): { convDirs: string[]; files: DiscoveredTranscript[] } {
  const convDirs: string[] = [];
  const files: DiscoveredTranscript[] = [];
  if (!existsSync(brainRoot)) return { convDirs, files };
  try {
    for (const entry of readdirSync(brainRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const convDir = resolve(brainRoot, entry.name);
      convDirs.push(convDir);
      const logFile = join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = statSync(logFile);
        if (st.isFile()) {
          files.push({ convDir, convId: entry.name, file: resolve(logFile), mtimeMs: st.mtimeMs, size: st.size });
        }
      } catch {
        /* 暂无 logs/transcript.jsonl 或正被创建：忽略 */
      }
    }
  } catch {
    /* 根目录不可读：忽略 */
  }
  return { convDirs, files };
}

/**
 * 启动 Antigravity 会话日志只读监控。
 *
 * @param deps - 监控依赖与可选配置。
 * @returns 带 stop 与 pollNow 的控制句柄。
 */
export function startAntigravityWatch(deps: AntigravityWatchDeps): AntigravityWatchHandle {
  const brainRoots = resolveAntigravityBrainRoots({ brainRoots: deps.brainRoots });
  const pollMs = Math.max(100, deps.pollMs ?? 1000);
  const dirScanMs = Math.max(500, deps.dirScanMs ?? 3000);
  const recentWindowMs = Math.max(60_000, deps.recentWindowMs ?? 24 * 60 * 60 * 1000);
  const maxTrackedFiles = Math.max(1, deps.maxTrackedFiles ?? 24);
  const terminalClearMs = Math.max(50, deps.terminalClearMs ?? 15000);
  const staleBusyMs = Math.max(1000, deps.staleBusyMs ?? 180000);
  const now = deps.now ?? (() => Date.now());

  const knownDirs = new Set<string>();
  const initialSizes = new Map<string, number>();
  const trackedConvId = new Map<string, string>();
  const offsets = new Map<string, number>();
  const partials = new Map<string, string>();
  const terminalTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastActiveAt = new Map<string, number>();
  const rootExists = new Map<string, boolean>();
  let lastDirScanAt = 0;
  let lastEventAt: string | null = null;
  let lastEventSource: 'antigravity-watcher' | null = null;
  let lastState: HostWorkStatusState | null = null;
  let lastTask: string | null = null;
  let stopped = false;

  const isWatchEnabled = (): boolean => {
    if (!deps.enabled) return true;
    try {
      return deps.enabled();
    } catch {
      return true;
    }
  };

  const cancelTerminalClear = (sessionId: string): void => {
    const timer = terminalTimers.get(sessionId);
    if (timer === undefined) return;
    clearTimeout(timer);
    terminalTimers.delete(sessionId);
  };

  const clearAllTrackedSessions = (): void => {
    let cleared = false;
    for (const sessionId of [...lastActiveAt.keys()]) {
      cancelTerminalClear(sessionId);
      if (deps.workStatus.clear(sessionId)) cleared = true;
      lastActiveAt.delete(sessionId);
    }
    if (cleared) deps.publishWorkStatus();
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
          `[antigravity-watch] transition session=${sessionId.replace(/^antigravity:/, '')} ${cur}->idle source=antigravity-watcher reason=terminal-clear`,
        );
      }
    }, terminalClearMs);
    timer.unref?.();
    terminalTimers.set(sessionId, timer);
  };

  const rescanDirectories = (initial: boolean): void => {
    const currentNow = now();
    lastDirScanAt = currentNow;
    const discovered: DiscoveredTranscript[] = [];
    for (const root of brainRoots) {
      const existsNow = existsSync(root);
      if (!initial && existsNow && rootExists.get(root) !== true) {
        deps.log?.info?.(`[antigravity-watch] root became available: ${root}`);
      }
      rootExists.set(root, existsNow);
      const scanned = scanTranscriptsInRoot(root);
      for (const convDir of scanned.convDirs) {
        if (initial) knownDirs.add(convDir);
      }
      for (const item of scanned.files) {
        discovered.push(item);
      }
    }

    discovered.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const recent = discovered.filter(
      (item) => currentNow - item.mtimeMs <= recentWindowMs || !knownDirs.has(item.convDir),
    );
    const selected = recent.slice(0, maxTrackedFiles);

    for (const item of selected) {
      const isNewDir = !knownDirs.has(item.convDir);
      knownDirs.add(item.convDir);
      trackedConvId.set(item.file, item.convId);
      if (initial) {
        offsets.set(item.file, item.size);
        partials.set(item.file, '');
        initialSizes.set(item.file, item.size);
      } else if (!offsets.has(item.file)) {
        const startOffset = isNewDir ? 0 : (initialSizes.get(item.file) ?? item.size);
        offsets.set(item.file, startOffset);
        partials.set(item.file, '');
        deps.log?.info?.(`[antigravity-watch] tailing transcript conv=${item.convId}`);
      }
    }

    if (initial) {
      for (const item of discovered) {
        if (!initialSizes.has(item.file)) initialSizes.set(item.file, item.size);
      }
    } else if (offsets.size > maxTrackedFiles * 2) {
      // 只保留最近活跃的选定文件，避免长跑内存缓慢增长。
      const keep = new Set(selected.map((s) => s.file));
      for (const file of [...offsets.keys()]) {
        if (!keep.has(file)) {
          offsets.delete(file);
          partials.delete(file);
          trackedConvId.delete(file);
        }
      }
    }
  };

  // 首扫定位文件尾：历史上遗留的会话绝不在应用启动时重新弹出。
  rescanDirectories(true);
  const rootsLogSummary = brainRoots.map((root) => `${root}(exists=${rootExists.get(root) === true})`).join(', ');
  deps.log?.info?.(
    `[antigravity-watch] started enabled=${isWatchEnabled()} roots=[${rootsLogSummary}] initialFiles=${offsets.size}`,
  );

  const handleMapped = (sessionId: string, mapped: AntigravityEventMapped, file: string): void => {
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
    lastEventSource = 'antigravity-watcher';
    lastState = mapped.state;
    if (mapped.task !== undefined) lastTask = mapped.task;
    deps.onEvent?.({ state: mapped.state, task: lastTask, at: lastEventAt, source: 'antigravity-watcher', file });
    if (stateChanged || taskChanged) {
      deps.publishWorkStatus();
      deps.log?.info?.(
        `[antigravity-watch] transition session=${sessionId.replace(/^antigravity:/, '')} ${prevState ?? 'idle'}->${mapped.state} source=antigravity-watcher`,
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
    let offset = offsets.get(file);
    if (offset === undefined) {
      offset = 0;
      partials.set(file, '');
    } else if (size < offset) {
      offset = 0;
      partials.set(file, '');
    }
    if (size <= offset) {
      offsets.set(file, size);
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
    const convId = trackedConvId.get(file) ?? 'unknown';
    const sessionId = `antigravity:${convId}`;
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
          const mapped = mapAntigravityLine(line);
          if (mapped) handleMapped(sessionId, mapped, file);
        }
      }
      offsets.set(file, offset);
      partials.set(file, remainder);
    } catch (error) {
      deps.log?.debug?.(`[antigravity-watch] read error: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  };

  const runPoll = (forceRescan: boolean): void => {
    if (stopped) return;
    const currentNow = now();
    if (forceRescan || currentNow - lastDirScanAt >= dirScanMs) {
      rescanDirectories(false);
    }
    if (!isWatchEnabled()) {
      clearAllTrackedSessions();
    }
    for (const file of [...offsets.keys()]) {
      readAppended(file);
    }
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
            `[antigravity-watch] transition session=${sessionId.replace(/^antigravity:/, '')} ${state}->idle source=antigravity-watcher reason=stale-timeout`,
          );
        }
        lastActiveAt.delete(sessionId);
      }
    }
    if (clearedAny) deps.publishWorkStatus();
  };

  const interval = setInterval(() => runPoll(false), pollMs);
  interval.unref?.();

  return {
    pollNow: () => runPoll(true),
    getStatus: () => ({
      enabled: !stopped && isWatchEnabled(),
      watchedRoots: brainRoots.map((path) => ({ path, exists: existsSync(path) })),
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
