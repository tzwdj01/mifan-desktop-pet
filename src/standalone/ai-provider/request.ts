/**
 * 请求解析与取消：把外部输入收成已校验的对象，并让模型调用可中止。
 *
 * 不发起网络请求；只负责解析与把 AbortSignal 接到 Promise 上。
 * 必须始终成立：解析失败必须有明确错误，不返回半成品。
 * @module dsh-pet/src/standalone/ai-provider/request
 */
import type { PetImageRef } from '../../host/image-attachment.ts';
import { MAX_IMAGES_PER_REQUEST, MAX_INPUT_CHARS, imageBlock, inputSchema, textBlock } from './limits.ts';

/** 请求解析后的内容分片：文本或已落盘的图片附件引用。 */
export type ParsedContentBlock = { type: 'text'; text: string } | { type: 'image'; attachment: PetImageRef };

/** 解析后的单条消息：纯文本保持字符串，含图片时保留分片数组。 */
export interface ParsedMessage {
  role: 'user' | 'assistant';
  content: string | ParsedContentBlock[];
}

/** 解析后的请求（尚未读取图片文件字节）。 */
export interface ParsedRequest {
  system: string;
  messages: ParsedMessage[];
  allowWebSearch?: boolean;
}

/**
 * 把调用方输入收敛为规范化消息（纯文本或含图片附件引用的分片数组）。
 * @param options - 调用方请求。
 * @param model - 当前选中的模型。
 * @returns 规范化请求、是否携带图片与可选的取消信号。
 * @throws 输入越界、角色顺序不合法、图片块无效或模型不匹配时抛出。
 */
export function parseRequest(
  options: unknown,
  model: string,
): { request: ParsedRequest; hasImages: boolean; signal?: AbortSignal } {
  const parsed = inputSchema.safeParse(options);
  if (!parsed.success || parsed.data.model !== model)
    throw new Error('Invalid standalone AI model selection or input.');
  const { data } = parsed;
  let totalImages = 0;
  const messages: ParsedMessage[] = data.messages
    .map((message): ParsedMessage => {
      if (typeof message.content === 'string') {
        return { role: message.role, content: message.content };
      }
      const blocks: ParsedContentBlock[] = [];
      let messageImages = 0;
      for (const block of message.content) {
        if (typeof block !== 'object' || block === null || !('type' in block)) continue;
        if (block.type === 'text') {
          const result = textBlock.safeParse(block);
          if (!result.success) throw new Error('Invalid standalone AI text input.');
          blocks.push({ type: 'text', text: result.data.text });
        } else if (block.type === 'image') {
          // 仅校验带 attachment 的新格式；不带 attachment 的旧测试/元数据块按非文本忽略。
          if (!('attachment' in block) || block.attachment === undefined) continue;
          const result = imageBlock.safeParse(block);
          if (!result.success) throw new Error('Invalid standalone AI image input.');
          blocks.push({ type: 'image', attachment: result.data.attachment });
          messageImages += 1;
        }
        // 其他 DSH 来源元数据块不进入请求。
      }
      totalImages += messageImages;
      if (messageImages === 0) {
        return {
          role: message.role,
          content: blocks.map((b) => (b.type === 'text' ? b.text : '')).join(''),
        };
      }
      return {
        role: message.role,
        content: blocks.filter((b) => b.type === 'image' || b.text.length > 0),
      };
    })
    .filter((message) =>
      typeof message.content === 'string'
        ? message.content.trim().length > 0
        : message.content.some((b) => b.type === 'image' || b.text.trim().length > 0),
    );
  const system = data.system ?? '';
  const size =
    system.length +
    messages.reduce(
      (sum, message) =>
        sum +
        (typeof message.content === 'string'
          ? message.content.length
          : message.content.reduce((partSum, part) => partSum + (part.type === 'text' ? part.text.length : 0), 0)),
      0,
    );
  if (
    size > MAX_INPUT_CHARS ||
    totalImages > MAX_IMAGES_PER_REQUEST ||
    messages.length === 0 ||
    messages[0].role !== 'user' ||
    messages[messages.length - 1]?.role !== 'user'
  ) {
    throw new Error('Standalone AI input is empty or exceeds limits.');
  }
  return {
    request: {
      system,
      messages,
      ...(data.allowWebSearch ? { allowWebSearch: true } : {}),
    },
    hasImages: totalImages > 0,
    signal: data.signal,
  };
}

/** 让等待中的读取也能响应取消。 */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('Standalone AI request cancelled.'));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error('Standalone AI request cancelled.'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
