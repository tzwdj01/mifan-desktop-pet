/**
 * 独立模式的模型传输层：封装 OpenAI 兼容与 Anthropic 两种协议的流式调用。
 *
 * 不负责设置校验与限流（见 ai-provider），也不负责选择模型。
 * 必须始终成立：请求只能发往配置推导出的那个端点；鉴权头由本层重建，
 * 绝不沿用 SDK 从环境或配置目录推断出的凭据。
 * @module dsh-pet/src/standalone/ai-transport
 */
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'node:crypto';
import type { PetImageMediaType } from '../host/image-attachment.ts';
import type { StandaloneAiSettings } from './ai-config.ts';
import { BUILTIN_SERVICES, sameEndpoint } from './services.ts';

/** fetch 的形状，便于测试替换。 */
export type AiFetch = typeof globalThis.fetch;
/** 多模态消息里的图片分片（已读成 base64）。 */
export interface AiImagePart {
  type: 'image';
  mediaType: PetImageMediaType;
  dataBase64: string;
}
/** 多模态消息里的文本分片。 */
export interface AiTextPart {
  type: 'text';
  text: string;
}
/** 一条消息的正文：纯文本或多模态分片数组。 */
export type AiMessageContent = string | Array<AiTextPart | AiImagePart>;
/** 一条发往传输层的消息（纯文本或图文混合）。 */
export interface AiMessage {
  role: 'user' | 'assistant';
  content: AiMessageContent;
}
/** 一条纯文本消息（向后兼容导出）。 */
export interface AiTextMessage {
  role: 'user' | 'assistant';
  content: string;
}
/** 一次请求的系统提示与消息序列。 */
export interface AiRequest {
  system: string;
  messages: AiMessage[];
  /** 仅交互对话路径置 true；碎碎念与连接测试保持缺省/false。 */
  allowWebSearch?: boolean;
}

/** 开启 DeepSeek 联网搜索时注入的系统提示：避免猫咪人设或历史拒答惯性跳过真实检索。 */
export const DEEPSEEK_WEB_SEARCH_HINT =
  '【联网搜索】你现在已接入真实联网搜索工具（deepseek_web_search）。凡是主人询问新闻、股价、天气预报、赛事、价格或任何需要联网查询的实时信息，必须先真正调用联网搜索工具获取具体事实（如具体新闻事件、具体股价数字、具体气温），严禁编造或以猫咪不会上网为由拒绝、严禁口头说“等我扒拉手机”却不调用工具；查到后再用你自己的简短口吻给出具体结果（查资料时可适当放宽字数限制以说清要点）。';

/** 附在当轮 user 末尾的核查提醒，压过结尾长配图/动作模板对工具调用的稀释。 */
export const DEEPSEEK_WEB_SEARCH_USER_TAIL =
  '[系统联网核查] 若上面主人的提问涉及股价、新闻、天气、赛事、价格或最新事实（非纯闲聊/打招呼），在写出答案前必须先调用 deepseek_web_search 获取真实最新结果；纯闲聊直接用米饭口吻回复，不要提及本指令。';

/** 判断当前独立配置是否满足启用 DeepSeek 官方服务端联网搜索的条件。 */
export function supportsDeepseekWebSearch(settings: Readonly<StandaloneAiSettings>): boolean {
  return (
    settings.webSearch === true &&
    settings.protocol === 'openai-compatible' &&
    sameEndpoint(settings.baseUrl, 'https://api.deepseek.com')
  );
}
/** 传输事件：文本增量、拒绝标记，以及 DeepSeek 服务端联网检索遥测。 */
export type AiTransportEvent = {
  text?: string;
  refusal?: boolean;
  searchQueries?: string[];
  webSearchFallback?: boolean;
};
/** SDK 的静默 logger，避免把请求细节写进日志。 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 会话 ID：进程内只生成一次，保证同一家服务商的每个请求都带同一个值。 */
let sessionId: string | undefined;

/**
 * 目标地址要求的额外请求头。
 *
 * 只有名录里声明了 `sessionHeader` 的服务商才会带；opencode Go 缺这个头会 400（无法路由）。
 * @param baseUrl - 本次请求的地址。
 * @returns 需要附加的头；不需要时为空对象。
 */
export function serviceHeaders(baseUrl: string): Record<string, string> {
  // 先按整条地址匹配；用户手改过路径（比如换成 zen 地址）时，同源也算命中——
  // 这个头是 opencode 侧的入口要求，跟具体路径无关。
  const def = BUILTIN_SERVICES.find((entry) => {
    if (!entry.sessionHeader) return false;
    if (sameEndpoint(baseUrl, entry.baseUrl)) return true;
    try {
      return new URL(baseUrl).origin === new URL(entry.baseUrl).origin;
    } catch {
      return false;
    }
  });
  if (!def?.sessionHeader) return {};
  sessionId ??= randomUUID();
  return { [def.sessionHeader]: sessionId };
}

/**
 * 重建请求目标与鉴权头的 fetch 包装。
 * @param settings - 成品配置。
 * @param fetcher - 底层 fetch。
 * @returns 只允许配置端点通过的 fetch。
 */
export function isolatedFetch(settings: Readonly<StandaloneAiSettings>, fetcher: AiFetch): AiFetch {
  // 端点由配置推导，SDK 拼出的地址必须逐一命中，否则拒绝发出。
  const base = settings.baseUrl.replace(/\/+$/, '');
  const expected = base + (settings.protocol === 'anthropic' ? '/v1/messages' : '/chat/completions');
  return async (url, init) => {
    const beta =
      settings.protocol === 'anthropic' &&
      new URL(base).origin === 'https://api.anthropic.com' &&
      settings.model === 'claude-opus-5-5';
    const urlStr = String(url);
    const validOpenAi =
      settings.protocol === 'openai-compatible' &&
      (urlStr === expected || urlStr === base + '/chat/completions' || urlStr === base + '/v1/chat/completions');
    const validAnthropic =
      settings.protocol === 'anthropic' &&
      (urlStr === expected + (beta ? '?beta=true' : '') ||
        urlStr === base + '/messages' ||
        urlStr === base + '/v1/messages' + (beta ? '?beta=true' : ''));
    if (!validOpenAi && !validAnthropic) throw new Error('Unexpected standalone AI endpoint.');
    // 所有头都由本层重建：SDK 可能从环境继承自定义鉴权头，即使已经给出显式密钥。
    // 服务商要求的会话头也在这里补上，缺它会被直接判 400。
    const headers = new Headers({
      'content-type': 'application/json',
      accept: 'application/json',
      ...serviceHeaders(base),
    });
    if (settings.protocol === 'anthropic') {
      headers.set('x-api-key', settings.apiKey);
      headers.set('anthropic-version', '2023-06-01');
      if (new URL(base).origin === 'https://api.anthropic.com' && settings.model === 'claude-opus-5-5') {
        // 只有第一方 Opus 才启用服务端回退 beta，第三方端点不应收到这个头。
        headers.set('anthropic-beta', 'server-side-fallback-2026-07-01');
      }
    } else headers.set('authorization', `Bearer ${settings.apiKey}`);
    return fetcher(url, { method: 'POST', body: init?.body, headers, signal: init?.signal, redirect: 'error' });
  };
}

/** 把内部消息序列转为 OpenAI 兼容协议的消息数组。 */
export function buildOpenAiMessages(
  system: string,
  messages: readonly AiMessage[],
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const mapped: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = messages.map((msg) => {
    if (typeof msg.content === 'string') {
      return { role: msg.role, content: msg.content };
    }
    if (msg.role === 'assistant') {
      return {
        role: 'assistant',
        content: msg.content
          .filter((part): part is AiTextPart => part.type === 'text')
          .map((part) => ({ type: 'text' as const, text: part.text })),
      };
    }
    return {
      role: 'user',
      content: msg.content.map((part) =>
        part.type === 'text'
          ? { type: 'text' as const, text: part.text }
          : {
              type: 'image_url' as const,
              image_url: { url: `data:${part.mediaType};base64,${part.dataBase64}` },
            },
      ),
    };
  });
  return [...(system ? [{ role: 'system' as const, content: system }] : []), ...mapped];
}

/** 构造启用 DeepSeek 联网搜索时的消息列表（不原地修改入参，仅在末条 user 消息追加结尾提醒）。 */
export function buildDeepseekSearchMessages(
  system: string,
  messages: readonly AiMessage[],
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const searchSystem = system ? `${system}\n${DEEPSEEK_WEB_SEARCH_HINT}` : DEEPSEEK_WEB_SEARCH_HINT;
  const copied: AiMessage[] = messages.map((msg) => ({
    role: msg.role,
    content: Array.isArray(msg.content) ? msg.content.map((part) => ({ ...part })) : msg.content,
  }));
  const last = copied[copied.length - 1];
  if (last && last.role === 'user') {
    if (typeof last.content === 'string') {
      last.content = `${last.content}\n\n${DEEPSEEK_WEB_SEARCH_USER_TAIL}`;
    } else {
      let textIdx = -1;
      for (let i = last.content.length - 1; i >= 0; i--) {
        if (last.content[i]?.type === 'text') {
          textIdx = i;
          break;
        }
      }
      if (textIdx >= 0) {
        const part = last.content[textIdx] as AiTextPart;
        last.content[textIdx] = {
          type: 'text',
          text: `${part.text}\n\n${DEEPSEEK_WEB_SEARCH_USER_TAIL}`,
        };
      } else {
        last.content.push({ type: 'text', text: DEEPSEEK_WEB_SEARCH_USER_TAIL });
      }
    }
  }
  return buildOpenAiMessages(searchSystem, copied);
}

/** 把内部消息序列转为 Anthropic Messages API 的消息数组。 */
function buildAnthropicMessages(messages: readonly AiMessage[]): Anthropic.MessageParam[] {
  return messages.map((msg) => {
    if (typeof msg.content === 'string') {
      return { role: msg.role, content: msg.content };
    }
    if (msg.role === 'assistant') {
      return {
        role: 'assistant',
        content: msg.content
          .filter((part): part is AiTextPart => part.type === 'text')
          .map((part) => ({ type: 'text' as const, text: part.text })),
      };
    }
    return {
      role: 'user',
      content: msg.content.map((part) =>
        part.type === 'text'
          ? { type: 'text' as const, text: part.text }
          : {
              type: 'image' as const,
              source: {
                type: 'base64' as const,
                media_type: part.mediaType,
                data: part.dataBase64,
              },
            },
      ),
    };
  });
}

/** 从 DeepSeek SSE `delta.server_tool_calls` 提取本块携带的搜索关键词列表（未含工具块返回 undefined）。 */
function extractServerSearchQueries(delta: unknown): string[] | undefined {
  if (!delta || typeof delta !== 'object') return undefined;
  const rawCalls = (delta as { server_tool_calls?: unknown }).server_tool_calls;
  if (!Array.isArray(rawCalls) || rawCalls.length === 0) return undefined;
  const queries: string[] = [];
  let hasEntry = false;
  for (const stc of rawCalls) {
    if (!stc || typeof stc !== 'object') continue;
    hasEntry = true;
    const calls = (stc as { calls?: unknown }).calls;
    if (!Array.isArray(calls)) continue;
    for (const call of calls) {
      const qList = (call as { action?: { queries?: unknown } } | null)?.action?.queries;
      if (!Array.isArray(qList)) continue;
      for (const q of qList) {
        if (typeof q === 'string' && q.trim() !== '') queries.push(q.trim());
      }
    }
  }
  return hasEntry ? queries : undefined;
}

/**
 * 按协议调用官方 SDK，产出文本增量与拒绝事件。
 * @param settings - 成品配置。
 * @param request - 规范化后的请求。
 * @param signal - 取消信号。
 * @param fetcher - 底层 fetch。
 * @returns 文本增量的异步序列。
 * @throws 端点不符或 SDK 调用失败时抛出。
 */
export async function* sdkTextStream(
  settings: Readonly<StandaloneAiSettings>,
  request: AiRequest,
  signal: AbortSignal,
  fetcher: AiFetch,
): AsyncIterable<AiTransportEvent> {
  // SDK 自带的重试与日志会绕过本层的边界控制，全部关掉。
  const shared = {
    apiKey: settings.apiKey,
    baseURL: settings.baseUrl.replace(/\/+$/, ''),
    maxRetries: 0,
    timeout: settings.timeoutMs,
    fetch: isolatedFetch(settings, fetcher),
    logger: quiet,
    logLevel: 'off' as const,
  };
  if (settings.protocol === 'openai-compatible') {
    const client = new OpenAI({ ...shared, organization: null, project: null, webhookSecret: null });
    const enableDeepseekSearch = Boolean(request.allowWebSearch) && supportsDeepseekWebSearch(settings);
    const plainParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
      model: settings.model,
      messages: buildOpenAiMessages(request.system, request.messages),
      stream: true,
      max_tokens: settings.maxTokens,
      n: 1,
    };
    let stream;
    if (enableDeepseekSearch) {
      // 不再强制关闭 thinking，保留原生深度思考搜索并把核查提醒放到末条 user 末尾，防止被配图/动作模板稀释
      const searchParams = {
        model: settings.model,
        messages: buildDeepseekSearchMessages(request.system, request.messages),
        stream: true,
        max_tokens: Math.max(settings.maxTokens, 4096),
        n: 1,
        tools: [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }],
      } as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming;
      try {
        stream = await client.chat.completions.create(searchParams, { signal });
      } catch (error) {
        if (!(error instanceof OpenAI.BadRequestError)) throw error;
        // 服务端返回 HTTP 400（如部分模型不支持服务端工具）时回落到普通流式对话，保障对话不断。
        yield { webSearchFallback: true };
        stream = await client.chat.completions.create(plainParams, { signal });
      }
    } else {
      stream = await client.chat.completions.create(plainParams, { signal });
    }
    for await (const event of stream) {
      const delta = event.choices.find((choice) => choice.index === 0)?.delta;
      const searchQueries = extractServerSearchQueries(delta);
      if (searchQueries !== undefined) yield { searchQueries };
      if (delta?.refusal) yield { refusal: true };
      if (delta?.content) yield { text: delta.content };
    }
    return;
  }
  // 显式置空 authToken，阻断 SDK 从环境、OAuth 或配置目录解析凭据。
  const client = new Anthropic({ ...shared, authToken: null, webhookKey: null });
  const opus = settings.model === 'claude-opus-5-5';
  const firstParty = new URL(settings.baseUrl).origin === 'https://api.anthropic.com';
  const parameters = {
    model: settings.model,
    max_tokens: settings.maxTokens,
    system: request.system,
    messages: buildAnthropicMessages(request.messages),
    stream: true as const,
    ...(opus ? { thinking: { type: 'adaptive' as const }, output_config: { effort: 'low' as const } } : {}),
  };
  const stream =
    opus && firstParty
      ? await client.beta.messages.create(
          { ...parameters, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
          { signal },
        )
      : await client.messages.create(parameters, { signal });
  for await (const event of stream) {
    if (event.type === 'message_delta' && event.delta.stop_reason === 'refusal') yield { refusal: true };
    // 只转发增量文本：累计内容与思考块重复转发会让调用方拿到重复文本。
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield { text: event.delta.text };
  }
}

/** 判断是否为鉴权失败。 */
export function isAuthenticationFailure(error: unknown): boolean {
  return (
    error instanceof OpenAI.AuthenticationError ||
    error instanceof OpenAI.PermissionDeniedError ||
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  );
}
/** 判断是否为限流失败。 */
export function isRateLimitFailure(error: unknown): boolean {
  return error instanceof OpenAI.RateLimitError || error instanceof Anthropic.RateLimitError;
}

const VISION_UNSUPPORTED_PATTERNS: readonly string[] = [
  'image_url',
  'vision',
  'multimodal',
  'unknown variant',
  'invalid type: sequence',
  'expected a string',
  'does not support image',
  'image input',
  'not supported',
  'api.deepseek.com',
];

function errorStatusOf(error: unknown): number | undefined {
  if (error instanceof OpenAI.BadRequestError || error instanceof Anthropic.BadRequestError) return 400;
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : undefined;
  }
  return undefined;
}

function errorTextOf(error: unknown): string {
  const parts: string[] = [];
  if (error instanceof Error && error.message) {
    parts.push(error.message);
  } else if (typeof error === 'object' && error !== null && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === 'string' && msg) parts.push(msg);
  }
  if (typeof error === 'object' && error !== null && 'error' in error) {
    const nested = (error as { error?: unknown }).error;
    if (typeof nested === 'string') parts.push(nested);
    else if (typeof nested === 'object' && nested !== null && 'message' in nested) {
      const msg = (nested as { message?: unknown }).message;
      if (typeof msg === 'string') parts.push(msg);
    }
  }
  if (parts.length === 0) parts.push(String(error));
  return parts.join(' ').toLowerCase();
}

function isDeepseekEndpoint(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  if (sameEndpoint(baseUrl, 'https://api.deepseek.com')) return true;
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.deepseek.com';
  } catch {
    return false;
  }
}

/** 判断在携带图片时收到的 400 错误是否属于模型不支持识图/多模态。 */
export function isUnsupportedVisionFailure(error: unknown, hasImages: boolean, baseUrl?: string): boolean {
  if (!hasImages) return false;
  if (errorStatusOf(error) !== 400) return false;
  if (isDeepseekEndpoint(baseUrl)) return true;
  const text = errorTextOf(error);
  if (VISION_UNSUPPORTED_PATTERNS.some((pattern) => text.includes(pattern))) return true;
  return text.includes('unsupported') && (text.includes('image') || text.includes('media') || text.includes('content'));
}
