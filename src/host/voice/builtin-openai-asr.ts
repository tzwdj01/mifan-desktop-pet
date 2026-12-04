/**
 * OpenAI 兼容协议语音识别（ASR）实现：
 * 面向独立版桌宠，支持标准 `/audio/transcriptions` 与多模态 Chat Audio（`/chat/completions` input_audio，如小米 MiMo）。
 * @module host/voice/builtin-openai-asr
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_ROOT, resolvePackagePath } from '../paths.ts';
import { registerSpeechProvider, resolveSpeechProvider } from './speech-registry.ts';
import {
  DEFAULT_SPEECH_TIMEOUT_MS,
  type SpeechInput,
  SpeechUnavailableError,
  type SpeechProvider,
} from './speech-types.ts';

/** 注册进语音识别目录的 provider id。 */
export const OPENAI_ASR_PROVIDER_ID = 'openai-compatible';

/** 默认转写模型名。 */
export const DEFAULT_OPENAI_ASR_MODEL = 'whisper-1';

/** 支持的 ASR 请求协议模式。 */
export type OpenAiAsrProtocol = 'transcriptions' | 'chat-audio';

/**
 * OpenAI 兼容 ASR 的运行时配置。
 */
export interface OpenAiAsrConfig {
  readonly enabled: boolean;
  readonly protocol?: OpenAiAsrProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  /** 可选：显式说明填写了独立 baseUrl 却缺少独立 Key（绝不跨站错借对话密钥）。 */
  readonly missingExplicitKey?: boolean;
}

/** 脱敏日志出口（严禁传入/输出任何密钥或鉴权头）。 */
export interface OpenAiAsrLogger {
  info?(message: string): void;
  warn?(message: string): void;
}

/**
 * 注入给 OpenAI 兼容 ASR provider 的依赖。
 */
export interface OpenAiAsrProviderDeps {
  readonly resolveConfig: () => OpenAiAsrConfig | undefined | Promise<OpenAiAsrConfig | undefined>;
  readonly log?: OpenAiAsrLogger;
}

/**
 * 语音识别连通性测试结果。
 */
export interface OpenAiAsrTestResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly endpoint?: string;
  readonly text?: string;
  readonly message: string;
}

const MIME_TO_EXT: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/flac': 'flac',
};

/** 归一化 URL 并拼出指定子路径；保留用户已完整粘贴的目标端点。 */
function buildEndpointUrl(rawBaseUrl: string, suffix: '/audio/transcriptions' | '/chat/completions'): string {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('ASR 服务地址格式无效，请填写以 http:// 或 https:// 开头的地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('ASR 服务地址仅支持 http:// 或 https:// 协议');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.toLowerCase().endsWith(suffix)) {
    return `${parsed.origin}${cleanPath}`;
  }
  if (!cleanPath) {
    return `${parsed.origin}/v1${suffix}`;
  }
  return `${parsed.origin}${cleanPath}${suffix}`;
}

/**
 * 归一化并校验标准转写端点 URL。
 * @param rawBaseUrl 用户填写的服务地址（如 https://example.com/v1 或完整转写端点）
 * @returns 标准化的 `/audio/transcriptions` 地址；空输入返回空串
 */
export function buildOpenAiTranscriptionsUrl(rawBaseUrl: string): string {
  return buildEndpointUrl(rawBaseUrl, '/audio/transcriptions');
}

/**
 * 归一化并校验 Chat Audio 转写端点 URL。
 * @param rawBaseUrl 用户填写的服务地址（如 https://api.xiaomimimo.com/v1）
 * @returns 标准化的 `/chat/completions` 地址；空输入返回空串
 */
export function buildOpenAiChatCompletionsUrl(rawBaseUrl: string): string {
  return buildEndpointUrl(rawBaseUrl, '/chat/completions');
}

/** 生成脱敏端点串（仅 origin + pathname，绝不含 query/hash/用户信息）。 */
function safeEndpointLog(endpoint: string): string {
  try {
    const u = new URL(endpoint);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '(invalid-url)';
  }
}

function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]' || host === '0.0.0.0';
  } catch {
    return false;
  }
}

function inferProtocol(config: { protocol?: OpenAiAsrProtocol; baseUrl: string; model: string }): OpenAiAsrProtocol {
  if (config.protocol === 'chat-audio' || config.protocol === 'transcriptions') return config.protocol;
  if (/xiaomimimo\.com/i.test(config.baseUrl) || /^mimo-/i.test(config.model.trim())) return 'chat-audio';
  return 'transcriptions';
}

function resolveMimeAndName(input: SpeechInput): { mimeType: string; fileName: string; format: string } {
  const rawFormat = 'format' in input && typeof input.format === 'string' ? input.format.trim().toLowerCase() : '';
  const rawMime =
    'mimeType' in input && typeof input.mimeType === 'string' ? input.mimeType.split(';')[0]?.trim().toLowerCase() : '';
  const mimeType = rawMime || (rawFormat ? `audio/${rawFormat}` : 'audio/wav');
  const ext = MIME_TO_EXT[mimeType] || rawFormat || 'wav';
  return { mimeType, fileName: `speech.${ext}`, format: ext };
}

function buildCombinedSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([externalSignal, timeoutSignal]);
  }
  return externalSignal;
}

async function readErrorSnippet(res: Response): Promise<string> {
  try {
    const raw = (await res.text()).replace(/\s+/g, ' ').trim();
    return raw.length > 220 ? `${raw.slice(0, 220)}…` : raw;
  } catch {
    return '';
  }
}

/** 从 Chat Audio 响应提取文本（优先 content，再兼容数组 text 与 reasoning_content）。 */
function extractChatAudioTranscript(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const choices = (body as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0] as { message?: unknown } | undefined;
  const msg = first?.message;
  if (!msg || typeof msg !== 'object') return null;
  const record = msg as { content?: unknown; reasoning_content?: unknown };
  if (typeof record.content === 'string') {
    const trimmed = record.content.trim();
    if (trimmed) return trimmed;
  }
  if (Array.isArray(record.content)) {
    const joined = record.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('')
      .trim();
    if (joined) return joined;
  }
  if (typeof record.reasoning_content === 'string') {
    const reasoning = record.reasoning_content.trim();
    if (reasoning) return reasoning;
  }
  return typeof record.content === 'string' ? record.content.trim() : null;
}

/** 根据状态码与端点生成可操作的中文诊断提示。 */
function formatAsrHttpError(
  status: number,
  endpoint: string,
  protocol: OpenAiAsrProtocol,
  model: string,
  snippet: string,
): string {
  const isDeepSeek = /api\.deepseek\.com/i.test(endpoint);
  const isMimoLike = /xiaomimimo\.com/i.test(endpoint) || /mimo/i.test(model);
  if (status === 404 && isDeepSeek) {
    return 'DeepSeek 官方目前不提供语音识别（ASR）接口（HTTP 404），请在设置中选择小米 MiMo / 硅基流动 / Groq / OpenAI 等 ASR 服务商';
  }
  if ((status === 404 || status === 400) && protocol === 'transcriptions' && isMimoLike) {
    return `小米 MiMo 语音模型不支持 /audio/transcriptions（HTTP ${status}），请将 ASR 协议模式切换为 Chat Audio (/chat/completions)`;
  }
  if (status === 401 || status === 403) {
    return `鉴权失败（HTTP ${status}），请检查 ASR 独立 API Key（填写独立 ASR 地址时不会自动借用对话密钥）`;
  }
  if (status === 404) {
    return `接口或模型不存在（HTTP 404），请检查服务地址、协议模式与模型名：${safeEndpointLog(endpoint)}`;
  }
  return `ASR 请求失败（HTTP ${status}${snippet ? `：${snippet}` : ''}）`;
}

/** 读取随包内置的中文语音探测音频（「你好米饭」），缺失时退回静音 WAV。 */
export function loadSpeechTestProbeAudio(): Uint8Array {
  const candidates = [
    resolvePackagePath('assets', 'sound', 'asr-probe.wav'),
    join(PACKAGE_ROOT, '..', 'assets', 'sound', 'asr-probe.wav'),
  ];
  for (const probeFile of candidates) {
    try {
      if (existsSync(probeFile)) {
        const buf = readFileSync(probeFile);
        if (buf.byteLength > 44) return new Uint8Array(buf);
      }
    } catch {
      /* 尝试下一个候选或退回静音探针 */
    }
  }
  return createSilentWavProbe();
}

/**
 * 构造一段最短可用的 16kHz 单声道静音 WAV，用于真实校验 `/audio/transcriptions` 连通性。
 * @returns 合法 WAV 字节序列
 */
export function createSilentWavProbe(): Uint8Array {
  const sampleRate = 16000;
  const sampleCount = 1600;
  const dataSize = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  return new Uint8Array(buffer);
}

/** 按指定协议执行一次 ASR 请求，返回状态码、端点、转写文本或诊断错误。 */
async function performAsrRequest(params: {
  protocol: OpenAiAsrProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  audio: Uint8Array;
  mimeType: string;
  fileName: string;
  format: string;
  signal: AbortSignal;
  log?: OpenAiAsrLogger;
  fetchImpl?: typeof fetch;
  kind: 'hear' | 'test';
}): Promise<
  | { ok: true; status: number; endpoint: string; text: string }
  | { ok: false; status?: number; endpoint: string; errorKind: string; message: string }
> {
  const endpoint =
    params.protocol === 'chat-audio'
      ? buildOpenAiChatCompletionsUrl(params.baseUrl)
      : buildOpenAiTranscriptionsUrl(params.baseUrl);
  if (!endpoint) {
    return {
      ok: false,
      endpoint: '',
      errorKind: 'missing-url',
      message: '未填写 ASR 服务地址，请在「打开米饭设置」中填写 Base URL',
    };
  }
  const safeUrl = safeEndpointLog(endpoint);
  const startedAt = Date.now();
  const headers: Record<string, string> = {};
  const apiKey = params.apiKey.trim();
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  if (!apiKey && /^https:/i.test(endpoint) && !isLoopbackEndpoint(endpoint)) {
    params.log?.warn?.(
      `[dsh-pet] asr:${params.kind}-blocked protocol=${params.protocol} endpoint=${safeUrl} model=${params.model} reason=missing-explicit-api-key`,
    );
    return {
      ok: false,
      endpoint,
      errorKind: 'missing-api-key',
      message: '未配置该 ASR 服务的独立 API Key（为避免跨站泄漏，填写独立 ASR 地址时不会借用上方对话密钥）',
    };
  }

  let body: BodyInit;
  if (params.protocol === 'chat-audio') {
    headers['content-type'] = 'application/json';
    const b64 = Buffer.from(params.audio).toString('base64');
    // 实测小米 MiMo 网关会注入系统提示，若附带 text 分段会直接 400 "ASR request must not include text parts"；只传纯音频块。
    body = JSON.stringify({
      model: params.model,
      messages: [
        {
          role: 'user',
          content: [{ type: 'input_audio', input_audio: { data: b64, format: params.format || 'wav' } }],
        },
      ],
    });
  } else {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(params.audio)], { type: params.mimeType }), params.fileName);
    form.append('model', params.model);
    body = form;
  }

  try {
    const fetchFn = params.fetchImpl ?? fetch;
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body,
      signal: params.signal,
    });
    const elapsedMs = Date.now() - startedAt;
    if (!res.ok) {
      const snippet = await readErrorSnippet(res);
      const message = formatAsrHttpError(res.status, endpoint, params.protocol, params.model, snippet);
      params.log?.warn?.(
        `[dsh-pet] asr:${params.kind}-failed protocol=${params.protocol} endpoint=${safeUrl} model=${params.model} audioBytes=${params.audio.byteLength} status=${res.status} elapsedMs=${elapsedMs} errorKind=http-${res.status}`,
      );
      return { ok: false, status: res.status, endpoint, errorKind: `http-${res.status}`, message };
    }
    const payload = (await res.json()) as unknown;
    const text =
      params.protocol === 'chat-audio'
        ? extractChatAudioTranscript(payload)
        : payload && typeof payload === 'object' && typeof (payload as { text?: unknown }).text === 'string'
          ? (payload as { text: string }).text.trim()
          : null;
    if (text === null) {
      params.log?.warn?.(
        `[dsh-pet] asr:${params.kind}-failed protocol=${params.protocol} endpoint=${safeUrl} model=${params.model} audioBytes=${params.audio.byteLength} status=${res.status} elapsedMs=${elapsedMs} errorKind=invalid-body`,
      );
      return {
        ok: false,
        status: res.status,
        endpoint,
        errorKind: 'invalid-body',
        message:
          params.protocol === 'chat-audio'
            ? 'OpenAI 兼容 ASR 响应异常（invalid body: 缺少 choices[0].message.content）'
            : 'OpenAI 兼容 ASR 响应异常（invalid body: 缺少 text 字段）',
      };
    }
    params.log?.info?.(
      `[dsh-pet] asr:${params.kind}-complete protocol=${params.protocol} endpoint=${safeUrl} model=${params.model} audioBytes=${params.audio.byteLength} status=${res.status} elapsedMs=${elapsedMs} textLen=${text.length}`,
    );
    return { ok: true, status: res.status, endpoint, text };
  } catch (error) {
    const elapsedMs = Date.now() - startedAt;
    const msg = error instanceof Error ? error.message : String(error);
    params.log?.warn?.(
      `[dsh-pet] asr:${params.kind}-failed protocol=${params.protocol} endpoint=${safeUrl} model=${params.model} audioBytes=${params.audio.byteLength} elapsedMs=${elapsedMs} errorKind=network`,
    );
    return { ok: false, endpoint, errorKind: 'network', message: `请求失败：${msg}` };
  }
}

/**
 * 构造 OpenAI 兼容 ASR SpeechProvider。
 * @param deps 动态配置解析依赖
 * @returns 符合 host/voice 契约的 SpeechProvider
 */
export function createOpenAiAsrProvider(deps: OpenAiAsrProviderDeps): SpeechProvider {
  return {
    id: OPENAI_ASR_PROVIDER_ID,
    name: 'OpenAI 兼容 (ASR)',
    async transcribe(input: SpeechInput): Promise<string> {
      const config = await deps.resolveConfig();
      if (!config?.enabled) {
        throw new SpeechUnavailableError('未启用 OpenAI 兼容语音识别（ASR），请在「打开米饭设置」中开启并配置');
      }
      if (!config.baseUrl.trim()) {
        throw new SpeechUnavailableError('未填写 ASR 服务地址，请在「打开米饭设置」中填写 Base URL');
      }
      const model = config.model.trim() || DEFAULT_OPENAI_ASR_MODEL;
      const protocol = inferProtocol({ protocol: config.protocol, baseUrl: config.baseUrl, model });
      if (config.missingExplicitKey && !isLoopbackEndpoint(config.baseUrl)) {
        throw new SpeechUnavailableError(
          '填写了独立 ASR 服务地址但未配置独立 API Key（不会借用对话密钥），请在「打开米饭设置 → 语音识别」填写',
        );
      }
      const { mimeType, fileName, format } = resolveMimeAndName(input);
      const externalSignal = 'signal' in input && input.signal instanceof AbortSignal ? input.signal : undefined;
      const result = await performAsrRequest({
        protocol,
        baseUrl: config.baseUrl,
        model,
        apiKey: config.apiKey,
        audio: input.audio,
        mimeType,
        fileName,
        format,
        signal: buildCombinedSignal(DEFAULT_SPEECH_TIMEOUT_MS, externalSignal),
        log: deps.log,
        kind: 'hear',
      });
      if (!result.ok) {
        if (result.errorKind === 'missing-api-key' || result.errorKind === 'missing-url') {
          throw new SpeechUnavailableError(result.message);
        }
        throw new Error(result.message);
      }
      return result.text;
    },
  };
}

/**
 * 若尚未注册，向全局语音目录注册 OpenAI 兼容 ASR（幂等，不覆盖已注册实例）。
 * @param deps 动态配置解析依赖
 */
export function ensureOpenAiAsrProvider(deps: OpenAiAsrProviderDeps): void {
  if (resolveSpeechProvider(OPENAI_ASR_PROVIDER_ID)) return;
  registerSpeechProvider(createOpenAiAsrProvider(deps));
}

/**
 * 发起一次中文语音探针（`assets/sound/asr-probe.wav` 或静音 WAV fallback），实测 ASR 地址、协议、密钥与模型。
 * @param options 待测连接配置
 * @returns 面向设置页展示的测试结果
 */
export async function testOpenAiAsrConnection(options: {
  readonly protocol?: OpenAiAsrProtocol;
  readonly baseUrl: string;
  readonly model?: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly audioProbe?: Uint8Array;
  readonly log?: OpenAiAsrLogger;
  readonly fetchImpl?: typeof fetch;
}): Promise<OpenAiAsrTestResult> {
  if (!options.baseUrl.trim()) {
    return { ok: false, message: '请先填写 ASR 服务地址（Base URL）' };
  }
  const model = options.model?.trim() || DEFAULT_OPENAI_ASR_MODEL;
  const protocol = inferProtocol({ protocol: options.protocol, baseUrl: options.baseUrl, model });
  try {
    const endpoint =
      protocol === 'chat-audio'
        ? buildOpenAiChatCompletionsUrl(options.baseUrl)
        : buildOpenAiTranscriptionsUrl(options.baseUrl);
    if (!endpoint) return { ok: false, message: '请先填写 ASR 服务地址（Base URL）' };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'ASR 服务地址格式无效',
    };
  }
  const audio = options.audioProbe ?? loadSpeechTestProbeAudio();
  const result = await performAsrRequest({
    protocol,
    baseUrl: options.baseUrl,
    model,
    apiKey: options.apiKey?.trim() || '',
    audio,
    mimeType: 'audio/wav',
    fileName: 'probe.wav',
    format: 'wav',
    signal: AbortSignal.timeout(options.timeoutMs ?? 12_000),
    log: options.log,
    fetchImpl: options.fetchImpl,
    kind: 'test',
  });
  if (!result.ok) {
    return {
      ok: false,
      ...(result.status !== undefined ? { status: result.status } : {}),
      ...(result.endpoint ? { endpoint: result.endpoint } : {}),
      message: result.message,
    };
  }
  const preview = result.text ? ` · 识别结果：「${result.text}」` : '';
  return {
    ok: true,
    status: result.status,
    endpoint: result.endpoint,
    ...(result.text ? { text: result.text } : {}),
    message: `连接成功（${result.endpoint} · ${model} · ${protocol}${preview}）`,
  };
}
