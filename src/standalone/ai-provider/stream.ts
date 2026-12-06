/**
 * 生成通道：把一次请求跑成文本增量序列，途中守住忙状态与额度上限。
 *
 * 不组装请求（归 ./request）、不定义限额（归 ./limits）、不管服务生命周期（归 ./create）。
 * 失败一律归一成固定文案：SDK 错误可能带地址、请求头或正文，只能进 cause 与日志。
 * 必须始终成立：同一时刻只有一个在途请求；返回或抛错前一定释放控制器并关闭传输。
 * @module dsh-pet/src/standalone/ai-provider/stream
 */
import { readFile } from 'node:fs/promises';
import type { PetImageSink } from '../../host/image-attachment.ts';
import {
  isAuthenticationFailure,
  isRateLimitFailure,
  isUnsupportedVisionFailure,
  sdkTextStream,
  supportsDeepseekWebSearch,
  type AiImagePart,
  type AiMessage,
  type AiRequest,
  type AiTextPart,
  type AiTransportEvent,
} from '../ai-transport.ts';
import { MAX_EVENTS, MAX_OUTPUT_CHARS } from './limits.ts';
import { abortable, parseRequest, type ParsedRequest } from './request.ts';
import type { AiRuntime } from './types.ts';

/** 本层自己写的固定文案：只有这些能原样透出给调用方。 */
const OWN_MESSAGES: readonly string[] = [
  'Standalone AI could not answer this request.',
  'Standalone AI returned no text.',
  'Standalone AI response exceeds limits.',
  '图片附件读取失败，请重新发送图片。',
];

const UNSUPPORTED_VISION_MESSAGE =
  '当前对话模型不支持识图/多模态（服务商返回 400）。请在设置页切换支持视觉的模型（如小米 MiMo 多模态、GPT-4o、Claude、Gemini 或 Qwen-VL）后再发图或截屏。';

/** 把传输层异常归一成可示人的错误；鉴权失败顺带置位暂停，等用户重新保存设置。 */
function normalizeFailure(
  runtime: AiRuntime,
  controller: AbortController,
  error: unknown,
  hasImages: boolean,
  baseUrl: string,
): Error {
  if (isAuthenticationFailure(error)) {
    runtime.paused = true;
    runtime.logger.warn('Standalone AI authentication failed; save settings again to resume.');
    return new Error('Standalone AI authentication failed. Check credentials and save settings again.', {
      cause: error,
    });
  }
  if (controller.signal.aborted) {
    return new Error('Standalone AI request cancelled or timed out.', { cause: error });
  }
  if (isRateLimitFailure(error)) {
    return new Error('Standalone AI provider rate limit reached. Please wait.', { cause: error });
  }
  if (isUnsupportedVisionFailure(error, hasImages, baseUrl)) {
    runtime.logger.warn('Standalone AI model rejected image input (HTTP 400).');
    return new Error(UNSUPPORTED_VISION_MESSAGE, { cause: error });
  }
  if (error instanceof Error && OWN_MESSAGES.includes(error.message)) return error;
  runtime.logger.warn('Standalone AI request failed.');
  return new Error('Standalone AI request failed. Check the endpoint and model settings.', { cause: error });
}

/** 把解析结果里的图片附件引用读成 base64 分片，供传输层组装多模态请求。 */
async function resolveRequestAttachments(
  parsed: ParsedRequest,
  attachments: PetImageSink | undefined,
  signal: AbortSignal,
): Promise<AiRequest> {
  const messages: AiMessage[] = [];
  for (const msg of parsed.messages) {
    if (typeof msg.content === 'string') {
      messages.push({ role: msg.role, content: msg.content });
      continue;
    }
    const parts: Array<AiTextPart | AiImagePart> = [];
    for (const block of msg.content) {
      if (block.type === 'text') {
        parts.push({ type: 'text', text: block.text });
        continue;
      }
      const hostPath = attachments?.imageHostPath?.({ attachmentId: block.attachment.attachmentId });
      if (!hostPath) {
        throw new Error('图片附件读取失败，请重新发送图片。');
      }
      let bytes: Buffer;
      try {
        bytes = await readFile(hostPath, { signal });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Error('图片附件读取失败，请重新发送图片。', { cause: error });
      }
      if (bytes.length === 0) {
        throw new Error('图片附件读取失败，请重新发送图片。');
      }
      parts.push({
        type: 'image',
        mediaType: block.attachment.mediaType,
        dataBase64: bytes.toString('base64'),
      });
    }
    messages.push({ role: msg.role, content: parts });
  }
  return {
    system: parsed.system,
    messages,
    ...(parsed.allowWebSearch ? { allowWebSearch: true } : {}),
  };
}

/**
 * 造生成函数。
 * @param runtime - 共享运行态（就绪判定、限流窗口、在途控制器）。
 * @param attachments - 可选的本地图片附件存储，用于在请求发送前读取图片字节。
 * @returns 接受 DSH 请求对象、产出文本增量的异步序列。
 */
export function createTextStream(
  runtime: AiRuntime,
  attachments?: PetImageSink,
): (options: unknown) => AsyncIterable<{ type: 'text'; text: string }> {
  return async function* stream(options) {
    if (!runtime.ready()) throw new Error('Standalone AI is not ready. Configure and enable the model first.');
    const settings = runtime.store.current();
    const { request: parsedRequest, hasImages, signal: callerSignal } = parseRequest(options, settings.model);
    if (callerSignal?.aborted) throw new Error('Standalone AI request cancelled.');
    if (runtime.active) throw new Error('Standalone AI is busy. Please wait.');
    const controller = new AbortController();
    runtime.active = controller;
    const webSearchActive = Boolean(parsedRequest.allowWebSearch) && supportsDeepseekWebSearch(settings);
    if (webSearchActive) {
      runtime.logger.info(`Standalone AI chat webSearch=on provider=deepseek-official model=${settings.model}`);
    }
    const callerAbort = () => controller.abort();
    callerSignal?.addEventListener('abort', callerAbort, { once: true });
    const timer = setTimeout(callerAbort, settings.timeoutMs);
    let iterator: AsyncIterator<AiTransportEvent> | undefined;
    let emitted = 0;
    let events = 0;
    let searchToolCalls = 0;
    const searchQueries: string[] = [];
    let webSearchFallback = false;
    let webSearchDoneLogged = false;
    const logWebSearchSummary = (): void => {
      if (!webSearchActive || webSearchDoneLogged) return;
      webSearchDoneLogged = true;
      const qSuffix = searchQueries.length > 0 ? ` queries=${JSON.stringify(searchQueries)}` : '';
      runtime.logger.info(
        `Standalone AI chat webSearch=done provider=deepseek-official model=${settings.model} toolCalls=${searchToolCalls} fallback=${webSearchFallback}${qSuffix}`,
      );
    };
    try {
      const request: AiRequest = hasImages
        ? await resolveRequestAttachments(parsedRequest, attachments, controller.signal)
        : (parsedRequest as AiRequest);
      if (controller.signal.aborted || !runtime.ready()) throw new Error('Standalone AI request cancelled.');
      iterator = sdkTextStream(settings, request, controller.signal, runtime.fetcher)[Symbol.asyncIterator]();
      while (true) {
        const part: IteratorResult<AiTransportEvent> = await abortable(iterator.next(), controller.signal);
        // 流式过程中设置可能被保存、服务也可能被释放，每次都重新确认。
        if (controller.signal.aborted || !runtime.ready()) throw new Error('Standalone AI request cancelled.');
        if (part.done) break;
        // 事件数也要有上限，防止对端用大量空块拖住进程。
        if (++events > MAX_EVENTS) throw new Error('Standalone AI response exceeds limits.');
        if (part.value.webSearchFallback) {
          webSearchFallback = true;
          runtime.logger.warn(
            `Standalone AI chat webSearch=fallback provider=deepseek-official model=${settings.model}`,
          );
        }
        if (Array.isArray(part.value.searchQueries)) {
          searchToolCalls += 1;
          for (const q of part.value.searchQueries) {
            if (searchQueries.length >= 8) break;
            if (!searchQueries.includes(q)) searchQueries.push(q);
          }
        }
        if (part.value.refusal) throw new Error('Standalone AI could not answer this request.');
        const text = part.value.text;
        if (!text) continue;
        emitted += text.length;
        if (emitted > MAX_OUTPUT_CHARS) throw new Error('Standalone AI response exceeds limits.');
        yield { type: 'text', text };
      }
      logWebSearchSummary();
      if (emitted === 0) throw new Error('Standalone AI returned no text.');
    } catch (error) {
      logWebSearchSummary();
      throw normalizeFailure(runtime, controller, error, hasImages, settings.baseUrl);
    } finally {
      logWebSearchSummary();
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', callerAbort);
      controller.abort();
      if (runtime.active === controller) runtime.active = undefined;
      // return() 可能等待挂起的读取；只观察结果，绝不阻塞取消。
      void iterator?.return?.().catch(() => runtime.logger.debug('Standalone AI transport closed.'));
    }
  };
}
