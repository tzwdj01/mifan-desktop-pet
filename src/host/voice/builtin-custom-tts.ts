/**
 * 自定义语音合成（TTS）实现：
 * 支持小米 MiMo Chat Audio（`/chat/completions` audio 输出、风格指令与音色克隆）与标准 OpenAI `/audio/speech`。
 * @module dsh-pet/src/host/voice/builtin-custom-tts
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { registerVoiceProvider, resolveVoice } from './registry.ts';
import { limitedVoiceId, type SynthInput, type VoiceFormat, type VoiceProvider } from './types.ts';

/** 注册进语音目录的固定 provider id。 */
export const CUSTOM_TTS_PROVIDER_ID = 'custom-tts';

/** 默认音色槽位 id；完整限定 id 为 `custom-tts/default`。 */
export const CUSTOM_TTS_DEFAULT_VOICE_ID = 'default';

/** 支持的自定义 TTS 请求协议模式。 */
export type CustomTtsProtocol = 'mimo-chat-audio' | 'openai-speech';

/** 自定义 TTS 运行时配置。 */
export interface CustomTtsConfig {
  readonly enabled: boolean;
  readonly protocol: CustomTtsProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly voice: string;
  readonly stylePrompt: string;
  readonly referenceAudioPath: string;
  readonly format: VoiceFormat;
  readonly apiKey: string;
  /** 显式填了独立地址却缺少独立密钥时为 true（绝不跨站错借 ASR/对话密钥）。 */
  readonly missingExplicitKey?: boolean;
}

/** 脱敏日志出口（严禁传入/输出任何密钥或鉴权头）。 */
export interface CustomTtsLogger {
  info?(message: string): void;
  warn?(message: string): void;
}

/** 注入给自定义 TTS provider 的依赖。 */
export interface CustomTtsProviderDeps {
  readonly resolveConfig: () => CustomTtsConfig | undefined;
  readonly log?: CustomTtsLogger;
  readonly fetchImpl?: typeof fetch;
}

/** 测试合成结果。 */
export interface CustomTtsTestResult {
  readonly ok: boolean;
  readonly message: string;
  readonly audioBase64?: string;
  readonly contentType?: string;
}

const DEFAULT_TEST_TEXT = '嗨呀～我是米饭，语音合成测试成功啦！';
const MAX_CLONE_REF_BYTES = 10 * 1024 * 1024;

/** 根据是否处于音色克隆模式，自动推导出兼容的小米 MiMo TTS 模型名。 */
export function resolveMimoEffectiveModel(rawModel: string, wantsClone: boolean): string {
  const model = rawModel.trim() || 'mimo-v2.5-tts';
  if (wantsClone && !/voiceclone/i.test(model) && /^mimo-.*-tts$/i.test(model)) {
    return `${model}-voiceclone`;
  }
  return model;
}

function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]' || host === '0.0.0.0';
  } catch {
    return false;
  }
}

function safeEndpointLog(endpoint: string): string {
  try {
    const u = new URL(endpoint);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '(invalid-url)';
  }
}

/**
 * 归一化自定义 TTS 请求地址：避免重复拼 `/v1`，并按协议补齐子路径。
 */
export function buildCustomTtsUrl(rawBaseUrl: string, protocol: CustomTtsProtocol): string {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('TTS 服务地址格式无效，请填写以 http:// 或 https:// 开头的地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('TTS 服务地址仅支持 http:// 或 https:// 协议');
  }
  const suffix = protocol === 'mimo-chat-audio' ? '/chat/completions' : '/audio/speech';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.toLowerCase().endsWith(suffix)) {
    return `${parsed.origin}${cleanPath}`;
  }
  if (!cleanPath) {
    return `${parsed.origin}/v1${suffix}`;
  }
  return `${parsed.origin}${cleanPath}${suffix}`;
}

function detectSampleMime(bytes: Uint8Array, filePath: string): string {
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return 'audio/wav';
  }
  const isId3 = bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  const isMp3Frame = bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  if (isId3 || isMp3Frame) return 'audio/mpeg';
  const ext = extname(filePath).toLowerCase();
  if (ext === '.mp3') return 'audio/mpeg';
  return 'audio/wav';
}

function hashReferenceFileSync(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return 'none';
  try {
    const buf = readFileSync(trimmed);
    return createHash('sha256').update(buf).digest('hex');
  } catch {
    return 'missing';
  }
}

/** 计算配置指纹：任一关键字段或参考音频内容变动即刷新缓存键。 */
export function computeCustomTtsFingerprint(cfg: CustomTtsConfig | undefined): string {
  if (!cfg) return 'unconfigured';
  const refHash = hashReferenceFileSync(cfg.referenceAudioPath);
  const isMimo = cfg.protocol === 'mimo-chat-audio';
  const wantsClone = isMimo && (/voiceclone/i.test(cfg.model) || cfg.voice.trim() === '__clone__');
  const effectiveModel = isMimo ? resolveMimoEffectiveModel(cfg.model, wantsClone) : cfg.model.trim();
  const parts = [
    cfg.protocol,
    cfg.baseUrl.trim(),
    effectiveModel,
    ...(isMimo ? [wantsClone ? 'clone' : 'preset'] : []),
    cfg.voice.trim(),
    cfg.stylePrompt,
    cfg.format,
    cfg.referenceAudioPath.trim(),
    refHash,
  ];
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 24);
}

async function readErrorSnippet(res: Response): Promise<string> {
  try {
    const raw = (await res.text()).replace(/\s+/g, ' ').trim();
    return raw.length > 220 ? `${raw.slice(0, 220)}…` : raw;
  } catch {
    return '';
  }
}

function formatTtsHttpError(status: number, endpoint: string, snippet: string): string {
  if (status === 401 || status === 403) {
    return `TTS 鉴权失败（HTTP ${status}），请检查 API 密钥`;
  }
  if (status === 404) {
    return `TTS 接口或模型不存在（HTTP 404），请检查地址与模型名：${safeEndpointLog(endpoint)}`;
  }
  if (status === 400 && /unknown voice/i.test(snippet) && /data:audio\//i.test(snippet)) {
    return `当前模型不支持音色克隆，请确认模型名称为 mimo-v2.5-tts-voiceclone（HTTP 400：${snippet}）`;
  }
  return `TTS 请求失败（HTTP ${status}${snippet ? `：${snippet}` : ''}）`;
}

async function resolveMimoTarget(cfg: CustomTtsConfig): Promise<{ model: string; voice: string; isClone: boolean }> {
  const rawVoice = cfg.voice.trim() || 'mimo_default';
  const rawModel = cfg.model.trim() || 'mimo-v2.5-tts';
  const refPath = cfg.referenceAudioPath.trim();
  const isCloneModel = /voiceclone/i.test(rawModel);
  const isCloneVoice = rawVoice === '__clone__';
  const wantsClone = isCloneModel || isCloneVoice;
  const effectiveModel = resolveMimoEffectiveModel(rawModel, wantsClone);
  if (!wantsClone) {
    return { model: effectiveModel, voice: rawVoice, isClone: false };
  }
  if (!refPath) {
    throw new Error(
      isCloneVoice
        ? '已选择音色克隆，请先上传参考音频文件（WAV / MP3）'
        : '使用音色克隆模型请先上传参考音频文件，或将模型切回 mimo-v2.5-tts',
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(refPath));
  } catch {
    throw new Error('参考音频文件读取失败，请重新上传');
  }
  if (bytes.byteLength === 0) {
    throw new Error('参考音频文件为空，请重新上传');
  }
  if (bytes.byteLength > MAX_CLONE_REF_BYTES) {
    throw new Error('参考音频不能超过 10 MB，请裁剪后重新上传');
  }
  const mime = detectSampleMime(bytes, refPath);
  return {
    model: effectiveModel,
    voice: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`,
    isClone: true,
  };
}

async function synthesizeWithConfig(
  cfg: CustomTtsConfig,
  text: string,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
  log?: CustomTtsLogger,
): Promise<{ bytes: Uint8Array; endpoint: string; format: VoiceFormat; model: string }> {
  const endpoint = buildCustomTtsUrl(cfg.baseUrl, cfg.protocol);
  if (!endpoint) {
    throw new Error('未配置自定义 TTS 接口地址，请在设置页填写 Base URL 或勾选沿用 ASR 配置');
  }
  const apiKey = cfg.apiKey.trim();
  const loopback = isLoopbackEndpoint(endpoint);
  if (!apiKey && !loopback) {
    throw new Error(
      cfg.missingExplicitKey
        ? '未配置自定义 TTS 独立 API Key（已填写独立地址时不会自动借用 ASR/对话密钥）'
        : '未配置自定义 TTS API Key，请在设置页填写密钥',
    );
  }
  const format: VoiceFormat = cfg.format === 'mp3' ? 'mp3' : 'wav';
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  let usedModel: string;
  let payload: Record<string, unknown>;
  if (cfg.protocol === 'mimo-chat-audio') {
    const target = await resolveMimoTarget(cfg);
    usedModel = target.model;
    const stylePrompt = cfg.stylePrompt.trim();
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    if (stylePrompt) messages.push({ role: 'user', content: stylePrompt });
    messages.push({ role: 'assistant', content: text });
    payload = {
      model: target.model,
      messages,
      audio: { format, voice: target.voice },
    };
  } else {
    const model = cfg.model.trim() || 'tts-1';
    usedModel = model;
    const voice = cfg.voice.trim() || 'alloy';
    payload = {
      model,
      input: text,
      voice,
      response_format: format,
    };
  }

  const fetchFn = fetchImpl ?? fetch;
  const startedAt = Date.now();
  const safeUrl = safeEndpointLog(endpoint);
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  const elapsedMs = Date.now() - startedAt;
  if (!res.ok) {
    const snippet = await readErrorSnippet(res);
    log?.warn?.(
      `[dsh-pet] custom-tts: failed protocol=${cfg.protocol} endpoint=${safeUrl} status=${res.status} ms=${elapsedMs}`,
    );
    throw new Error(formatTtsHttpError(res.status, endpoint, snippet));
  }

  let bytes: Uint8Array;
  if (cfg.protocol === 'mimo-chat-audio') {
    const body = (await res.json()) as {
      choices?: Array<{ message?: { audio?: { data?: unknown } } }>;
    };
    const b64 = body?.choices?.[0]?.message?.audio?.data;
    if (typeof b64 !== 'string' || !b64.trim()) {
      throw new Error('MiMo TTS 响应缺少 choices[0].message.audio.data');
    }
    bytes = new Uint8Array(Buffer.from(b64.trim(), 'base64'));
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  if (bytes.byteLength === 0) {
    throw new Error('TTS 服务端返回了空音频');
  }
  log?.info?.(
    `[dsh-pet] custom-tts: ok protocol=${cfg.protocol} endpoint=${safeUrl} format=${format} bytes=${bytes.byteLength} ms=${elapsedMs}`,
  );
  return { bytes, endpoint, format, model: usedModel };
}

/** 构造自定义语音合成 VoiceProvider。 */
export function createCustomTtsProvider(deps: CustomTtsProviderDeps): VoiceProvider {
  return {
    id: CUSTOM_TTS_PROVIDER_ID,
    name: '自定义语音合成',
    voices: [{ id: CUSTOM_TTS_DEFAULT_VOICE_ID, name: '自定义音色（小米 MiMo）', tag: '自定义 / 克隆' }],
    get format(): VoiceFormat {
      return deps.resolveConfig()?.format === 'mp3' ? 'mp3' : 'wav';
    },
    timeoutMs: 30_000,
    cacheFingerprint: () => computeCustomTtsFingerprint(deps.resolveConfig()),
    async synthesize({ text, signal }: SynthInput): Promise<Uint8Array> {
      const cfg = deps.resolveConfig();
      if (!cfg || !cfg.enabled) {
        throw new Error('自定义语音合成未启用，请在设置页开启');
      }
      const { bytes } = await synthesizeWithConfig(cfg, text, signal, deps.fetchImpl, deps.log);
      return bytes;
    },
  };
}

/** 确保自定义语音合成 provider 已登记；重复调用无副作用。 */
export function ensureCustomTtsProvider(deps: CustomTtsProviderDeps): void {
  if (resolveVoice(limitedVoiceId(CUSTOM_TTS_PROVIDER_ID, CUSTOM_TTS_DEFAULT_VOICE_ID))) return;
  registerVoiceProvider(createCustomTtsProvider(deps));
}

/** 用当前或草稿配置发起一次合成自检并返回 Base64 音频用于页面试听。 */
export async function testCustomTtsSynthesis(
  cfg: CustomTtsConfig,
  text?: string,
  fetchImpl?: typeof fetch,
): Promise<CustomTtsTestResult> {
  const sampleText = typeof text === 'string' && text.trim() ? text.trim() : DEFAULT_TEST_TEXT;
  try {
    const { bytes, endpoint, format, model } = await synthesizeWithConfig(
      cfg,
      sampleText,
      AbortSignal.timeout(30_000),
      fetchImpl,
    );
    return {
      ok: true,
      message: `合成成功（${safeEndpointLog(endpoint)} · ${model || 'default'}）`,
      audioBase64: Buffer.from(bytes).toString('base64'),
      contentType: format === 'mp3' ? 'audio/mpeg' : 'audio/wav',
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
