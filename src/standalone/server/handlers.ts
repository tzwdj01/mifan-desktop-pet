/**
 * 内置路由处理器：设置页、连通性自检、模型清单与版本检查。
 *
 * 不负责分发与监听；请求体已由上层解析并限长。
 * 必须始终成立：设置页只回本机数据，绝不回显凭据。
 * @module dsh-pet/src/standalone/server/handlers
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicSettings, validateSettings, type StandaloneSettingsService } from '../settings.ts';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import type { HotUpdateManager } from '../../host/hot-update/manager.ts';
import { PACKAGE_ROOT } from '../../host/paths.ts';
import {
  createUpdateChecker,
  RELEASES_PAGE_URL,
  type UpdateChecker,
  type UpdateCheckResult,
} from '../../host/update-check.ts';
import { UPDATE_CHECK_INTERVAL_SET } from '../../host/config/constants.ts';
import { rejectRequest } from '../request-security.ts';
import type { ModelDiscoveryInput } from '../ai-provider/types.ts';
import { sendJson } from './respond.ts';

/** 读完请求体并解析成 JSON；空体当作空对象。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    req.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    req.once('end', resolve);
    req.once('error', reject);
  });
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

/** 只接受对象形态的草稿；数组、标量与 null 一律当未填。 */
function asDraft(body: unknown): ModelDiscoveryInput {
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as ModelDiscoveryInput) : {};
}

/**
 * 创建设置读写处理器（GET 读，POST 存）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function settingsHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  let windowStart = Date.now();
  let count = 0;
  return async (req, res) => {
    if (!ai) {
      rejectRequest(res, 503, '本机 AI 设置尚未就绪');
      return;
    }
    if (req.method === 'GET') {
      sendJson(res, 200, publicSettings(ai.getSettings()));
      return;
    }
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 GET 或 POST');
      return;
    }
    if (Date.now() - windowStart >= 60000) {
      windowStart = Date.now();
      count = 0;
    }
    count += 1;
    // 保存是重操作，按一分钟窗口限流，避免设置页反复重试打爆磁盘。
    if (count > 20) {
      rejectRequest(res, 429, '保存过于频繁，请稍后再试');
      return;
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      rejectRequest(res, 415, '请使用 JSON 保存设置');
      return;
    }
    try {
      const input = validateSettings(await readJsonBody(req));
      sendJson(res, 200, publicSettings(await ai.saveSettings(input)));
    } catch {
      rejectRequest(res, 400, '设置未保存：请检查接口地址、模型名称、密钥和数值范围');
    }
  };
}

/**
 * 创建连通性测试处理器（POST）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function testHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    try {
      const input = asDraft(await readJsonBody(req));
      if (ai?.testConnection) sendJson(res, 200, await ai.testConnection(input));
      else sendJson(res, 200, { ok: false, message: '当前环境未配置测试能力' });
    } catch {
      sendJson(res, 400, { ok: false, message: '请求格式无效' });
    }
  };
}

/**
 * 创建语音识别（ASR）连通性测试处理器（POST）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function testAsrHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    try {
      const body = await readJsonBody(req);
      const raw =
        body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
      const input = {
        protocol:
          raw.protocol === 'chat-audio' || raw.protocol === 'transcriptions'
            ? (raw.protocol as 'chat-audio' | 'transcriptions')
            : undefined,
        baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : undefined,
        model: typeof raw.model === 'string' ? raw.model : undefined,
        apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : undefined,
        useChatConfig: typeof raw.useChatConfig === 'boolean' ? raw.useChatConfig : undefined,
      };
      if (ai?.testAsrConnection) sendJson(res, 200, await ai.testAsrConnection(input));
      else sendJson(res, 200, { ok: false, message: '当前环境未配置语音识别测试能力' });
    } catch {
      sendJson(res, 400, { ok: false, message: '请求格式无效' });
    }
  };
}

/**
 * 创建自定义语音合成（TTS）试听自检处理器（POST /standalone-ai/test-tts）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function testTtsHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    try {
      const body = await readJsonBody(req);
      const raw =
        body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
      const input = {
        protocol:
          raw.protocol === 'mimo-chat-audio' || raw.protocol === 'openai-speech'
            ? (raw.protocol as 'mimo-chat-audio' | 'openai-speech')
            : undefined,
        useAsrConfig: typeof raw.useAsrConfig === 'boolean' ? raw.useAsrConfig : undefined,
        baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : undefined,
        model: typeof raw.model === 'string' ? raw.model : undefined,
        voice: typeof raw.voice === 'string' ? raw.voice : undefined,
        stylePrompt: typeof raw.stylePrompt === 'string' ? raw.stylePrompt : undefined,
        referenceAudioPath: typeof raw.referenceAudioPath === 'string' ? raw.referenceAudioPath : undefined,
        format: raw.format === 'wav' || raw.format === 'mp3' ? (raw.format as 'wav' | 'mp3') : undefined,
        apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : undefined,
        text: typeof raw.text === 'string' ? raw.text : undefined,
      };
      if (ai?.testTtsConnection) sendJson(res, 200, await ai.testTtsConnection(input));
      else sendJson(res, 200, { ok: false, message: '当前环境未配置自定义语音合成测试能力' });
    } catch {
      sendJson(res, 400, { ok: false, message: '请求格式无效' });
    }
  };
}

/**
 * 创建音色克隆参考音频上传处理器（POST /standalone-ai/tts-sample）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function ttsSampleHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    try {
      const body = await readJsonBody(req);
      const raw =
        body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
      const fileName = typeof raw.fileName === 'string' ? raw.fileName : '';
      const dataBase64 = typeof raw.dataBase64 === 'string' ? raw.dataBase64 : '';
      if (!dataBase64.trim()) {
        sendJson(res, 400, { ok: false, message: '缺少参考音频数据' });
        return;
      }
      if (!ai?.saveTtsSample) {
        sendJson(res, 200, { ok: false, message: '当前环境不支持上传参考音频' });
        return;
      }
      const result = await ai.saveTtsSample({ fileName, dataBase64 });
      sendJson(res, result.ok ? 200 : 400, result);
    } catch {
      sendJson(res, 400, { ok: false, message: '请求格式无效' });
    }
  };
}

/**
 * 创建模型清单处理器（POST）。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function modelsHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    if (!ai?.discoverModels) {
      sendJson(res, 200, { ok: false, code: 'input', message: '当前环境未配置模型清单能力' });
      return;
    }
    try {
      sendJson(res, 200, await ai.discoverModels(asDraft(await readJsonBody(req))));
    } catch {
      sendJson(res, 400, { ok: false, code: 'input', message: '请求格式无效' });
    }
  };
}

/**
 * 创建余额查询处理器（POST）。
 *
 * 服务商与密钥都取自已保存的设置，请求体不参与：避免调用方把密钥经查询接口再传一遍。
 * @param ai - 设置服务。
 * @returns 处理请求的异步函数。
 */
export function balanceHandler(
  ai: StandaloneSettingsService | undefined,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    if (!ai?.queryBalance) {
      sendJson(res, 200, { ok: false, provider: '', reason: 'unsupported' });
      return;
    }
    try {
      sendJson(res, 200, await ai.queryBalance());
    } catch {
      sendJson(res, 200, { ok: false, provider: '', reason: 'fetch-error', message: '余额查询失败' });
    }
  };
}

/** 读取当前包版本号（优先调用方传入，其次 PACKAGE_ROOT/package.json）。 */
function readCurrentPackageVersion(): string {
  try {
    const parsed = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '1.0.0';
  } catch {
    return '0.0.0';
  }
}

/** 按入参解析或创建一个共享的更新检查器实例。 */
export function resolveUpdateChecker(options?: {
  currentVersion?: string;
  checker?: UpdateChecker;
  stateFile?: string;
}): UpdateChecker {
  if (options?.checker) return options.checker;
  return createUpdateChecker({
    currentVersion: options?.currentVersion ?? readCurrentPackageVersion(),
    stateFile: options?.stateFile,
  });
}

/**
 * 创建 GitHub Releases 检查更新处理器（GET `?force=1` / `?cachedOnly=1` / `?intervalHours=`）。
 *
 * @param options - 可选当前版本号、状态文件路径、自定义检查器或热更新管理器。
 * @returns 处理请求的异步函数。
 */
export function checkUpdateHandler(options?: {
  currentVersion?: string;
  checker?: UpdateChecker;
  stateFile?: string;
  hotUpdate?: HotUpdateManager;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const fallbackVersion = options?.currentVersion ?? readCurrentPackageVersion();
  const checker = resolveUpdateChecker(options);
  const hotUpdate = options?.hotUpdate;
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      rejectRequest(res, 405, '仅支持 GET');
      return;
    }
    let force = false;
    let cachedOnly = false;
    let ttlOverrideMs: number | undefined;
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const flag = url.searchParams.get('force');
      force = flag === '1' || flag === 'true';
      const cachedFlag = url.searchParams.get('cachedOnly');
      cachedOnly = cachedFlag === '1' || cachedFlag === 'true';
      const hoursParam = url.searchParams.get('intervalHours');
      const hours = hoursParam !== null ? Number(hoursParam) : NaN;
      if (Number.isInteger(hours) && UPDATE_CHECK_INTERVAL_SET.has(hours)) {
        // 留 60s 宽限，确保按间隔定时检查不被 6h 默认缓存挡住。
        ttlOverrideMs = Math.max(0, hours * 60 * 60 * 1000 - 60 * 1000);
      }
    } catch {
      /* 忽略畸形查询参数，按非强制处理 */
    }
    if (cachedOnly) {
      const status: UpdateCheckResult = checker.status
        ? { ...checker.status() }
        : { ok: true, currentVersion: fallbackVersion, hasUpdate: false, releaseUrl: RELEASES_PAGE_URL };
      if (hotUpdate) {
        const hot = hotUpdate.status();
        status.hotUpdatePhase = hot.phase;
        if (hot.readyVersion && status.latestVersion && hot.readyVersion === status.latestVersion) {
          status.hotUpdateAvailable = true;
        }
      }
      sendJson(res, 200, status);
      return;
    }
    const result: UpdateCheckResult = { ...(await checker.check(force, ttlOverrideMs)) };
    if (hotUpdate) {
      if (result.ok && result.hasUpdate && result.latestVersion) {
        try {
          const probe = await hotUpdate.probeVersion(result.latestVersion);
          result.hotUpdateAvailable = probe.hotUpdateAvailable;
          if (probe.hotUpdateBytes !== undefined) result.hotUpdateBytes = probe.hotUpdateBytes;
          if (probe.hotUpdateReason) result.hotUpdateReason = probe.hotUpdateReason;
        } catch {
          result.hotUpdateAvailable = false;
        }
      }
      result.hotUpdatePhase = hotUpdate.status().phase;
    }
    sendJson(res, 200, result);
  };
}

/**
 * 创建「忽略此版本更新」处理器（POST `{ version }`）。
 *
 * @param options - 可选当前版本号、状态文件路径或自定义检查器。
 * @returns 处理请求的异步函数。
 */
export function ignoreUpdateHandler(options?: {
  currentVersion?: string;
  checker?: UpdateChecker;
  stateFile?: string;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const fallbackVersion = options?.currentVersion ?? readCurrentPackageVersion();
  const checker = resolveUpdateChecker(options);
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    try {
      const body = (await readJsonBody(req)) as { version?: unknown } | null;
      const version = typeof body?.version === 'string' ? body.version.trim().replace(/^v/i, '') : '';
      if (!version) {
        rejectRequest(res, 400, '缺少要忽略的版本号');
        return;
      }
      const result = checker.ignoreVersion
        ? checker.ignoreVersion(version)
        : {
            ok: true,
            currentVersion: fallbackVersion,
            hasUpdate: false,
            releaseUrl: RELEASES_PAGE_URL,
            ignoredVersion: version,
            ignored: true,
          };
      sendJson(res, 200, result);
    } catch {
      rejectRequest(res, 400, '请求格式无效');
    }
  };
}

/** 查询当前热更新状态（GET /standalone-ai/hot-update/status）。 */
export function hotUpdateStatusHandler(
  hotUpdate?: HotUpdateManager,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      rejectRequest(res, 405, '仅支持 GET');
      return;
    }
    if (!hotUpdate) {
      sendJson(res, 200, {
        phase: 'idle',
        downloadedBytes: 0,
        totalBytes: 0,
        bundledVersion: readCurrentPackageVersion(),
        activeOverlayVersion: null,
        canRestart: false,
      });
      return;
    }
    sendJson(res, 200, hotUpdate.status());
  };
}

/** 触发增量热更新下载、验签校验与落盘切换（POST /standalone-ai/hot-update/apply）。 */
export function hotUpdateApplyHandler(
  hotUpdate?: HotUpdateManager,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    let version: string | undefined;
    try {
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        rejectRequest(res, 400, '请求格式无效');
        return;
      }
      const rawVer = (body as { version?: unknown }).version;
      if (rawVer !== undefined && typeof rawVer !== 'string') {
        rejectRequest(res, 400, '版本号格式无效');
        return;
      }
      if (typeof rawVer === 'string' && rawVer.trim()) {
        version = rawVer.trim().replace(/^v/i, '');
      }
    } catch {
      rejectRequest(res, 400, '请求格式无效');
      return;
    }
    if (!hotUpdate) {
      sendJson(res, 200, {
        phase: 'error',
        downloadedBytes: 0,
        totalBytes: 0,
        bundledVersion: readCurrentPackageVersion(),
        activeOverlayVersion: null,
        canRestart: false,
        message: '当前运行模式不支持应用内热更新，请下载全量安装包',
      });
      return;
    }
    let wait = false;
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const flag = url.searchParams.get('wait');
      wait = flag === '1' || flag === 'true';
    } catch {
      /* 忽略畸形查询参数 */
    }
    const task = hotUpdate.applyUpdate(version);
    if (wait) {
      sendJson(res, 200, await task);
      return;
    }
    void task.catch(() => undefined);
    sendJson(res, 200, hotUpdate.status());
  };
}

/** 热更新落盘就绪后立即重启应用（POST /standalone-ai/hot-update/restart）。 */
export function hotUpdateRestartHandler(
  hotUpdate?: HotUpdateManager,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== 'POST') {
      rejectRequest(res, 405, '仅支持 POST');
      return;
    }
    if (!hotUpdate) {
      sendJson(res, 200, { ok: false, message: '当前运行模式不支持自动重启' });
      return;
    }
    if (!hotUpdate.status().canRestart) {
      sendJson(res, 409, { ok: false, message: '尚未有已就绪的热更新版本' });
      return;
    }
    const restarted = hotUpdate.restart();
    sendJson(res, 200, {
      ok: restarted,
      message: restarted ? '正在重启米饭以切换新版本…' : '当前环境无法自动重启，请手动重新打开应用',
    });
  };
}
