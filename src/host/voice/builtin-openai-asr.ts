/**
 * OpenAI 兼容协议语音识别（ASR）实现：
 * 面向独立版桌宠，对接任意 `/v1/audio/transcriptions` 端点（OpenAI、Groq、SiliconFlow 或本地 Whisper 服务）。
 * @module host/voice/builtin-openai-asr
 */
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

/**
 * OpenAI 兼容 ASR 的运行时配置。
 */
export interface OpenAiAsrConfig {
  readonly enabled: boolean;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

/**
 * 注入给 OpenAI 兼容 ASR provider 的依赖。
 */
export interface OpenAiAsrProviderDeps {
  readonly resolveConfig: () => OpenAiAsrConfig | undefined | Promise<OpenAiAsrConfig | undefined>;
}

/**
 * 语音识别连通性测试结果。
 */
export interface OpenAiAsrTestResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly endpoint?: string;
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

/**
 * 归一化并校验转写端点 URL。
 * @param rawBaseUrl 用户填写的服务地址（如 https://example.com/v1 或完整转写端点）
 * @returns 标准化的 `/audio/transcriptions` 地址；空输入返回空串
 */
export function buildOpenAiTranscriptionsUrl(rawBaseUrl: string): string {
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
  if (/\/audio\/transcriptions$/i.test(cleanPath)) {
    return `${parsed.origin}${cleanPath}`;
  }
  if (!cleanPath) {
    return `${parsed.origin}/v1/audio/transcriptions`;
  }
  return `${parsed.origin}${cleanPath}/audio/transcriptions`;
}

function resolveMimeAndName(input: SpeechInput): { mimeType: string; fileName: string } {
  const rawFormat = 'format' in input && typeof input.format === 'string' ? input.format.trim().toLowerCase() : '';
  const rawMime =
    'mimeType' in input && typeof input.mimeType === 'string' ? input.mimeType.split(';')[0]?.trim().toLowerCase() : '';
  const mimeType = rawMime || (rawFormat ? `audio/${rawFormat}` : 'audio/wav');
  const ext = MIME_TO_EXT[mimeType] || rawFormat || 'wav';
  return { mimeType, fileName: `speech.${ext}` };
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
      const endpoint = buildOpenAiTranscriptionsUrl(config.baseUrl);
      if (!endpoint) {
        throw new SpeechUnavailableError('未填写 ASR 服务地址，请在「打开米饭设置」中填写 Base URL');
      }
      const model = config.model.trim() || DEFAULT_OPENAI_ASR_MODEL;
      const apiKey = config.apiKey.trim();
      const { mimeType, fileName } = resolveMimeAndName(input);
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(input.audio)], { type: mimeType }), fileName);
      form.append('model', model);

      const headers: Record<string, string> = {};
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      const externalSignal = 'signal' in input && input.signal instanceof AbortSignal ? input.signal : undefined;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: form,
        signal: buildCombinedSignal(DEFAULT_SPEECH_TIMEOUT_MS, externalSignal),
      });
      if (!res.ok) {
        const snippet = await readErrorSnippet(res);
        throw new Error(`OpenAI 兼容 ASR 请求失败（HTTP ${res.status}${snippet ? `: ${snippet}` : ''}）`);
      }
      const body = (await res.json()) as { text?: unknown };
      if (!body || typeof body.text !== 'string') {
        throw new Error('OpenAI 兼容 ASR 响应异常（invalid body: 缺少 text 字段）');
      }
      return body.text.trim();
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
 * 发起一次轻量静音 WAV 上传，实测 ASR 服务地址、密钥与模型是否连通可用。
 * @param options 待测连接配置
 * @returns 面向设置页展示的测试结果
 */
export async function testOpenAiAsrConnection(options: {
  readonly baseUrl: string;
  readonly model?: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
}): Promise<OpenAiAsrTestResult> {
  let endpoint: string;
  try {
    endpoint = buildOpenAiTranscriptionsUrl(options.baseUrl);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'ASR 服务地址格式无效',
    };
  }
  if (!endpoint) {
    return { ok: false, message: '请先填写 ASR 服务地址（Base URL）' };
  }
  const model = options.model?.trim() || DEFAULT_OPENAI_ASR_MODEL;
  const apiKey = options.apiKey?.trim() || '';
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(createSilentWavProbe())], { type: 'audio/wav' }), 'probe.wav');
  form.append('model', model);
  const headers: Record<string, string> = {};
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(options.timeoutMs ?? 12_000),
    });
    if (!res.ok) {
      const snippet = await readErrorSnippet(res);
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: res.status,
          endpoint,
          message: `鉴权失败（HTTP ${res.status}），请检查 ASR API Key 是否正确`,
        };
      }
      if (res.status === 404) {
        return {
          ok: false,
          status: res.status,
          endpoint,
          message: `接口或模型不存在（HTTP 404），请检查服务地址与模型名：${endpoint}`,
        };
      }
      return {
        ok: false,
        status: res.status,
        endpoint,
        message: `连接失败（HTTP ${res.status}${snippet ? `：${snippet}` : ''}）`,
      };
    }
    const body = (await res.json()) as { text?: unknown };
    if (!body || typeof body.text !== 'string') {
      return {
        ok: false,
        status: res.status,
        endpoint,
        message: `接口返回 HTTP ${res.status}，但响应缺少 text 字段`,
      };
    }
    return {
      ok: true,
      status: res.status,
      endpoint,
      message: `连接成功（${endpoint} · ${model}）`,
    };
  } catch (error) {
    return {
      ok: false,
      endpoint,
      message: `请求失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
