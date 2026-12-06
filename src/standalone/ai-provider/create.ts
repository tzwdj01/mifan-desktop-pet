/**
 * 独立 AI 服务的装配根：初始化设置存储、维护就绪与暂停状态，把生成通道与连接测试接到门面上。
 *
 * 不解析请求（归 ./request）、不定义限额（归 ./limits）、不写通道细节（归 ./stream 与 ./test-connection）。
 * 必须始终成立：设置读不安全时整体失败，不顺势启用环境里的旧凭据。
 * @module dsh-pet/src/standalone/ai-provider/create
 */
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { type StandaloneLogger } from '../context.ts';
import { createAiConfig, type StandaloneAiSettings, type StandaloneAiPublicSettings } from '../ai-config.ts';
import {
  BUILTIN_ASR_PRESETS,
  BUILTIN_SERVICES,
  BUILTIN_TTS_PRESETS,
  CUSTOM_SERVICE,
  MIMO_TTS_VOICES,
  builtinService,
  inferAsrProtocol,
  inferTtsProtocol,
  sameEndpoint,
  type AsrProtocol,
  type TtsProtocol,
} from '../services.ts';
import type {
  AiRuntime,
  AiStore,
  ModelDiscoveryInput,
  StandaloneAiDependencies,
  StandaloneAiService,
} from './types.ts';
import { PROVIDER } from './limits.ts';
import { discoverModels } from './list-models.ts';
import { testOpenAiAsrConnection } from '../../host/voice/builtin-openai-asr.ts';
import {
  testCustomTtsSynthesis,
  type CustomTtsConfig,
  type CustomTtsProtocol,
} from '../../host/voice/builtin-custom-tts.ts';
import { queryStandaloneBalance } from './balance.ts';
import { createTextStream } from './stream.ts';
import { testAiConnection } from './test-connection.ts';

/**
 * 设置页需要的服务商目录：与后端名录同源，前端不再抄一份地址。
 * 自定义排第一且没有地址——它的 profile 永远是用户自己填的那份。
 */
const SERVICE_CATALOG = [
  { id: CUSTOM_SERVICE, label: '自定义', keyName: 'CUSTOM_API_KEY' as const, protocol: 'openai-compatible' as const },
  ...BUILTIN_SERVICES,
];

/**
 * 把服务商目录附在设置视图上。
 * @param settings - 脱敏设置。
 * @returns 设置 + 目录；目录是静态数据，不含任何密钥。
 */
function withCatalog<T extends StandaloneAiPublicSettings>(
  settings: T,
): T & {
  services: typeof SERVICE_CATALOG;
  asrPresets: typeof BUILTIN_ASR_PRESETS;
  ttsPresets: typeof BUILTIN_TTS_PRESETS;
  mimoVoices: typeof MIMO_TTS_VOICES;
} {
  return {
    ...settings,
    services: SERVICE_CATALOG,
    asrPresets: BUILTIN_ASR_PRESETS,
    ttsPresets: BUILTIN_TTS_PRESETS,
    mimoVoices: MIMO_TTS_VOICES,
  };
}

/** 按规则解析生效的 ASR 地址、协议与密钥：只要显式填了 asr.baseUrl，就绝不借用对话侧 cur.apiKey。 */
function resolveEffectiveAsr(
  cur: Readonly<StandaloneAiSettings>,
  override?: {
    protocol?: AsrProtocol;
    baseUrl?: string;
    model?: string;
    apiKey?: string;
    useChatConfig?: boolean;
  },
): {
  enabled: boolean;
  protocol: AsrProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  missingExplicitKey: boolean;
} {
  const useChat = typeof override?.useChatConfig === 'boolean' ? override.useChatConfig : cur.asr.useChatConfig;
  const savedBase = cur.asr.baseUrl.trim();
  const explicitBase = typeof override?.baseUrl === 'string' ? override.baseUrl.trim() : savedBase;
  const borrowChat = explicitBase === '' && useChat;
  const baseUrl = explicitBase || (borrowChat ? cur.baseUrl.trim() : '');
  const model = (typeof override?.model === 'string' ? override.model.trim() : cur.asr.model.trim()) || 'whisper-1';
  const draftKey = typeof override?.apiKey === 'string' ? override.apiKey.trim() : '';
  const sameSavedAsrTarget = !override?.baseUrl || !savedBase || sameEndpoint(explicitBase, savedBase);
  const storedAsrKey = sameSavedAsrTarget ? cur.asr.apiKey.trim() : '';
  // 安全规则：
  // 1) 只要 explicitBase (asr.baseUrl) 非空，绝不借用对话侧 cur.apiKey；且草稿切去不同域名时也不携带旧 ASR 密钥；
  // 2) 仅当 explicitBase 留空且开启沿用时，才整体借用对话服务 cur.baseUrl + cur.apiKey（优先已保存同源密钥/对话密钥）。
  const apiKey = draftKey || (borrowChat ? cur.apiKey.trim() || storedAsrKey : storedAsrKey);
  const hasExplicitUrl = explicitBase.length > 0;
  const missingExplicitKey = hasExplicitUrl && apiKey.length === 0;
  const protocol =
    override?.protocol ??
    (typeof override?.baseUrl === 'string' || typeof override?.model === 'string'
      ? inferAsrProtocol(baseUrl, model)
      : (cur.asr.protocol ?? inferAsrProtocol(baseUrl, model)));
  return {
    enabled: cur.asr.enabled,
    protocol,
    baseUrl,
    model,
    apiKey,
    missingExplicitKey,
  };
}

const MAX_TTS_SAMPLE_BYTES = 5 * 1024 * 1024;

/** 按规则解析生效的自定义 TTS 地址、协议与密钥（开启沿用且地址留空或与 ASR 同源时复用 ASR 端点与密钥）。 */
export function resolveEffectiveTts(
  cur: Readonly<StandaloneAiSettings>,
  override?: {
    protocol?: CustomTtsProtocol;
    useAsrConfig?: boolean;
    baseUrl?: string;
    model?: string;
    voice?: string;
    stylePrompt?: string;
    referenceAudioPath?: string;
    format?: 'wav' | 'mp3';
    apiKey?: string;
  },
): CustomTtsConfig {
  const useAsr = typeof override?.useAsrConfig === 'boolean' ? override.useAsrConfig : cur.tts.useAsrConfig;
  const savedBase = cur.tts.baseUrl.trim();
  const explicitBase = typeof override?.baseUrl === 'string' ? override.baseUrl.trim() : savedBase;
  const effectiveAsr = resolveEffectiveAsr(cur);
  const asrBase = effectiveAsr.baseUrl.trim();
  const borrowAsr = useAsr && (explicitBase === '' || (asrBase !== '' && sameEndpoint(explicitBase, asrBase)));
  const baseUrl = borrowAsr && explicitBase === '' ? asrBase : explicitBase;
  const model = (typeof override?.model === 'string' ? override.model.trim() : cur.tts.model.trim()) || 'mimo-v2.5-tts';
  const voice = (typeof override?.voice === 'string' ? override.voice.trim() : cur.tts.voice.trim()) || 'mimo_default';
  const stylePrompt = typeof override?.stylePrompt === 'string' ? override.stylePrompt : cur.tts.stylePrompt;
  const referenceAudioPath =
    typeof override?.referenceAudioPath === 'string'
      ? override.referenceAudioPath.trim()
      : cur.tts.referenceAudioPath.trim();
  const format = override?.format === 'mp3' || override?.format === 'wav' ? override.format : cur.tts.format;
  const draftKey = typeof override?.apiKey === 'string' ? override.apiKey.trim() : '';
  const sameSavedTtsTarget = !override?.baseUrl || !savedBase || sameEndpoint(explicitBase, savedBase);
  const storedTtsKey = sameSavedTtsTarget ? cur.tts.apiKey.trim() : '';
  const apiKey = draftKey || (borrowAsr ? storedTtsKey || effectiveAsr.apiKey.trim() : storedTtsKey);
  const missingExplicitKey = explicitBase.length > 0 && !borrowAsr && apiKey.length === 0;
  const protocol: TtsProtocol =
    override?.protocol ??
    (typeof override?.baseUrl === 'string' || typeof override?.model === 'string'
      ? inferTtsProtocol(baseUrl, model)
      : (cur.tts.protocol ?? inferTtsProtocol(baseUrl, model)));
  return {
    enabled: cur.tts.enabled,
    protocol,
    baseUrl,
    model,
    voice,
    stylePrompt,
    referenceAudioPath,
    format,
    apiKey,
    missingExplicitKey,
  };
}

/** 校验并原子保存音色克隆参考音频样本到 `<home>/dsh-pet/tts-samples/ref-<sha256_12>.<ext>`。 */
async function saveTtsSampleFile(
  home: string,
  input: { fileName: string; dataBase64: string },
): Promise<{ ok: true; path: string; fileName: string; bytes: number } | { ok: false; message: string }> {
  const rawData = typeof input.dataBase64 === 'string' ? input.dataBase64.trim() : '';
  const stripped =
    rawData.startsWith('data:') && rawData.includes(',') ? rawData.slice(rawData.indexOf(',') + 1) : rawData;
  const cleanB64 = stripped.replace(/\s+/g, '');
  if (!cleanB64) return { ok: false, message: '参考音频内容不能为空' };
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length === 0) return { ok: false, message: '参考音频解码失败' };
  if (buf.length > MAX_TTS_SAMPLE_BYTES) {
    return { ok: false, message: '参考音频不能超过 5 MiB' };
  }
  const isWavMagic =
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x41 &&
    buf[10] === 0x56 &&
    buf[11] === 0x45;
  const isMp3Magic =
    (buf.length >= 3 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) ||
    (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
  const lowerExt = extname(typeof input.fileName === 'string' ? input.fileName : '').toLowerCase();
  let resolvedExt: 'wav' | 'mp3' | undefined;
  if (isWavMagic) resolvedExt = 'wav';
  else if (isMp3Magic) resolvedExt = 'mp3';
  else if (lowerExt === '.wav') resolvedExt = 'wav';
  else if (lowerExt === '.mp3') resolvedExt = 'mp3';
  if (!resolvedExt) {
    return { ok: false, message: '仅支持 WAV 或 MP3 格式的参考音频' };
  }
  const sha12 = createHash('sha256').update(buf).digest('hex').slice(0, 12);
  const savedName = `ref-${sha12}.${resolvedExt}`;
  const samplesDir = join(home, 'dsh-pet', 'tts-samples');
  await mkdir(samplesDir, { recursive: true });
  const targetPath = join(samplesDir, savedName);
  const partPath = `${targetPath}.part.${process.pid}.${Date.now()}`;
  await writeFile(partPath, buf);
  await rename(partPath, targetPath);
  return { ok: true, path: targetPath, fileName: savedName, bytes: buf.length };
}

/**
 * 保存设置：单飞、先中止在途请求，失败即暂停，等下一次保存成功才恢复。
 * @throws 服务已释放、另一次保存正在进行，或存储层校验/落盘失败时。
 */
async function saveSettings(runtime: AiRuntime, store: AiStore, input: unknown): Promise<StandaloneAiPublicSettings> {
  if (runtime.disposed) throw new Error('Standalone AI is disposed.');
  if (runtime.saving) throw new Error('Standalone AI settings are being saved.');
  runtime.saving = true;
  // 保存期间先中止在途请求，避免旧设置继续产生输出。
  runtime.active?.abort();
  try {
    const result = await store.save(input);
    if (!runtime.disposed) runtime.paused = false;
    return result;
  } catch (error) {
    runtime.paused = true;
    throw error;
  } finally {
    runtime.saving = false;
  }
}

/**
 * 内置服务的模型清单地址与对话地址不同级（opencode 就是），只有草稿地址命中该家时才用它。
 * @param settings - 当前成品配置。
 * @param input - 本次请求里用户填的地址。
 * @returns 显式清单地址；自定义或地址不符时返回 undefined，交回按 baseUrl 推导。
 */
function discoveryUrl(settings: Readonly<StandaloneAiSettings>, input: ModelDiscoveryInput): string | undefined {
  const def = builtinService(settings.service);
  if (!def?.modelsUrl) return undefined;
  const base = (input.baseUrl !== undefined ? input.baseUrl : settings.baseUrl).trim();
  return sameEndpoint(base, def.baseUrl) ? def.modelsUrl : undefined;
}

/**
 * 创建独立模式 AI 服务。
 * @param home - DSH_HOME。
 * @param logger - 日志出口。
 * @param dependencies - 测试注入的传输与时钟。
 * @returns AI 服务。
 * @throws 设置无法安全读取时抛出。
 */
export function createStandaloneAi(
  home: string,
  logger: StandaloneLogger,
  dependencies: StandaloneAiDependencies = {},
): StandaloneAiService {
  let store: AiStore;
  try {
    store = createAiConfig(home);
  } catch {
    logger.error('Cannot securely load standalone AI settings.');
    // 持久化损坏或权限不安全时不能顺势启用环境里的旧凭据，宁可整体失败。
    throw new Error('Cannot securely load standalone AI settings.');
  }
  const runtime: AiRuntime = {
    store,
    logger,
    fetcher: dependencies.fetch ?? globalThis.fetch.bind(globalThis),
    disposed: false,
    paused: false,
    saving: false,
    active: undefined,
    ready(): boolean {
      return (
        !runtime.disposed &&
        !runtime.paused &&
        !runtime.saving &&
        !!store.current().model &&
        !!store.current().baseUrl &&
        !!store.current().apiKey
      );
    },
  };
  const modelOf = (): string => store.current().model;

  return {
    currentSelection: () => ({ provider: PROVIDER, model: runtime.ready() ? modelOf() : '' }),
    listProviders: () => (runtime.ready() ? [{ id: PROVIDER, name: 'Standalone AI' }] : []),
    listModels: async (provider) =>
      runtime.ready() && provider === PROVIDER ? [{ id: modelOf(), name: modelOf() }] : [],
    resolveModelInfo: async (provider = PROVIDER, model = modelOf(), signal) =>
      runtime.ready() && !signal?.aborted && provider === PROVIDER && model === modelOf()
        ? { id: model, name: model }
        : undefined,
    stream: createTextStream(runtime, dependencies.attachments),
    getSettings: () => withCatalog(store.publicSettings()),
    saveSettings: async (input) => withCatalog(await saveSettings(runtime, store, input)),
    isReady: () => runtime.ready(),
    balanceAuth: () => ({ provider: store.current().service, apiKey: store.current().apiKey }),
    deepseekKey: () => store.current().deepseekApiKey,
    asrConfig: () => resolveEffectiveAsr(store.current()),
    ttsConfig: () => resolveEffectiveTts(store.current()),
    testAsrConnection: (input) => {
      if (runtime.disposed) return Promise.resolve({ ok: false, message: '服务已关闭' });
      const effective = resolveEffectiveAsr(store.current(), input);
      return testOpenAiAsrConnection({
        protocol: effective.protocol,
        baseUrl: effective.baseUrl,
        model: effective.model,
        apiKey: effective.apiKey,
        log: logger,
        fetchImpl: dependencies.fetch,
      });
    },
    testTtsConnection: (input) => {
      if (runtime.disposed) return Promise.resolve({ ok: false, message: '服务已关闭' });
      const effective = resolveEffectiveTts(store.current(), input);
      return testCustomTtsSynthesis(effective, input.text, dependencies.fetch);
    },
    saveTtsSample: (input) => {
      if (runtime.disposed) return Promise.resolve({ ok: false, message: '服务已关闭' });
      return saveTtsSampleFile(home, input);
    },
    testConnection: (input) =>
      runtime.disposed
        ? Promise.resolve({ ok: false, message: '服务已关闭' })
        : testAiConnection(runtime.fetcher, store.current(), input),
    discoverModels: (input) =>
      runtime.disposed
        ? Promise.resolve({ ok: false, code: 'input', message: '服务已关闭' })
        : discoverModels(runtime.fetcher, store.current(), {
            ...input,
            modelsUrl: discoveryUrl(store.current(), input),
          }),
    queryBalance: async () =>
      runtime.disposed
        ? { ok: false, provider: '', reason: 'unsupported' }
        : queryStandaloneBalance(store.current().service, store.current().apiKey),
    dispose() {
      runtime.disposed = true;
      runtime.active?.abort();
    },
  };
}
