import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { createAiConfig } from './ai-config.ts';
import { MAX_IMAGES_PER_REQUEST, MAX_INPUT_CHARS } from './ai-provider/limits.ts';
import { parseRequest } from './ai-provider/request.ts';
import { createTextStream } from './ai-provider/stream.ts';
import type { AiRuntime } from './ai-provider/types.ts';
import {
  buildDeepseekSearchMessages,
  DEEPSEEK_WEB_SEARCH_USER_TAIL,
  isUnsupportedVisionFailure,
  type AiFetch,
  type AiMessage,
} from './ai-transport.ts';
import { createStandaloneAttachments } from './attachments.ts';

const silent = { info() {}, warn() {}, error() {}, debug() {} };

function makePng(width = 16, height = 16): Buffer {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeWebpVp8L(width = 32, height = 24): Buffer {
  const buf = Buffer.alloc(25);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(17, 4);
  buf.write('WEBP', 8, 'latin1');
  buf.write('VP8L', 12, 'latin1');
  buf.writeUInt32LE(5, 16);
  buf[20] = 0x2f;
  buf.writeUInt32LE((((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)) >>> 0, 21);
  return buf;
}

function makeRuntime(home: string, fetcher: AiFetch): AiRuntime {
  const store = createAiConfig(home);
  return {
    store,
    logger: silent,
    fetcher,
    disposed: false,
    paused: false,
    saving: false,
    active: undefined,
    ready() {
      return !this.disposed && !this.paused && !this.saving && !!store.current().model && !!store.current().baseUrl;
    },
  };
}

async function collect(stream: AsyncIterable<{ text: string }>): Promise<string> {
  const chunks: string[] = [];
  for await (const part of stream) chunks.push(part.text);
  return chunks.join('');
}

const VALID_REF = {
  attachmentId: 'sha256:' + 'a'.repeat(64),
  mediaType: 'image/png' as const,
  bytes: 24,
  width: 16,
  height: 16,
};

describe('parseRequest multimodal support', () => {
  test('保留带 attachment 的 image 块并设置 hasImages=true，同时忽略无 attachment 的旧测试块', () => {
    const res = parseRequest(
      {
        provider: 'standalone',
        model: 'gpt-4o',
        system: 'sys',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', data: 'legacy-ignored' },
              { type: 'text', text: '历史' },
            ],
          },
          { role: 'assistant', content: '好的' },
          {
            role: 'user',
            content: [
              { type: 'text', text: '看看这个' },
              { type: 'image', attachment: VALID_REF },
            ],
            source: { kind: 'user' },
          },
        ],
      },
      'gpt-4o',
    );
    assert.equal(res.hasImages, true);
    assert.equal(res.request.messages[0]?.content, '历史');
    assert.deepEqual(res.request.messages[2]?.content, [
      { type: 'text', text: '看看这个' },
      { type: 'image', attachment: VALID_REF },
    ]);
  });

  test('超过 MAX_IMAGES_PER_REQUEST 或文本超限或非法 attachmentId 时拒绝', () => {
    const tooMany = Array.from({ length: MAX_IMAGES_PER_REQUEST + 1 }, () => ({
      type: 'image',
      attachment: VALID_REF,
    }));
    assert.throws(
      () =>
        parseRequest(
          {
            provider: 'standalone',
            model: 'gpt-4o',
            messages: [{ role: 'user', content: [{ type: 'text', text: '图太多' }, ...tooMany] }],
          },
          'gpt-4o',
        ),
      /limits/,
    );
    assert.throws(
      () =>
        parseRequest(
          {
            provider: 'standalone',
            model: 'gpt-4o',
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'a'.repeat(MAX_INPUT_CHARS + 1) },
                  { type: 'image', attachment: VALID_REF },
                ],
              },
            ],
          },
          'gpt-4o',
        ),
      /input|limits/i,
    );
    assert.throws(
      () =>
        parseRequest(
          {
            provider: 'standalone',
            model: 'gpt-4o',
            messages: [
              {
                role: 'user',
                content: [{ type: 'image', attachment: { ...VALID_REF, attachmentId: 'sha256:../bad' } }],
              },
            ],
          },
          'gpt-4o',
        ),
      /image input/i,
    );
  });
});

describe('multimodal transport & stream', () => {
  test('OpenAI 兼容协议发送 image_url base64 data URI', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pet-mm-openai-'));
    let capturedBody: Record<string, unknown> | undefined;
    try {
      const attachments = createStandaloneAttachments(home);
      const png = makePng(16, 16);
      const [ref] = await attachments.saveImages([{ mediaType: 'image/png', data: png }]);
      const runtime = makeRuntime(home, async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body));
        return new Response(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '这是一张PNG图' } }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      await runtime.store.save({
        service: 'custom',
        keys: { CUSTOM_API_KEY: 'sk-test' },
        profiles: { custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test/v1', model: 'gpt-4o' } },
      });
      const stream = createTextStream(runtime, attachments);
      const reply = await collect(
        stream({
          provider: 'standalone',
          model: 'gpt-4o',
          system: '你是米饭',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: '这是什么？' },
                { type: 'image', attachment: ref! },
              ],
            },
          ],
        }),
      );
      assert.equal(reply, '这是一张PNG图');
      const msgs = capturedBody?.messages as Array<{ role: string; content: unknown }>;
      assert.equal(msgs[1]?.role, 'user');
      assert.deepEqual(msgs[1]?.content, [
        { type: 'text', text: '这是什么？' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('Anthropic 协议发送 base64 image source 块', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pet-mm-anthropic-'));
    let capturedBody: Record<string, unknown> | undefined;
    try {
      const attachments = createStandaloneAttachments(home);
      const webp = makeWebpVp8L(32, 24);
      const [ref] = await attachments.saveImages([{ mediaType: 'image/webp', data: webp }]);
      const runtime = makeRuntime(home, async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body));
        const events = [
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '看到WebP图啦' } },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
        ];
        return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        });
      });
      await runtime.store.save({
        service: 'custom',
        keys: { CUSTOM_API_KEY: 'sk-ant' },
        profiles: {
          custom: { protocol: 'anthropic', baseUrl: 'https://example.test/v1', model: 'claude-sonnet-4' },
        },
      });
      const stream = createTextStream(runtime, attachments);
      const reply = await collect(
        stream({
          provider: 'standalone',
          model: 'claude-sonnet-4',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: '描述一下' },
                { type: 'image', attachment: ref! },
              ],
            },
          ],
        }),
      );
      assert.equal(reply, '看到WebP图啦');
      const msgs = capturedBody?.messages as Array<{ role: string; content: unknown }>;
      assert.deepEqual(msgs[0]?.content, [
        { type: 'text', text: '描述一下' },
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/webp', data: webp.toString('base64') },
        },
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('buildDeepseekSearchMessages 对多模态数组追加文本尾注而不破坏图片分片或修改入参', () => {
    const input: AiMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '看看股价截图' },
          { type: 'image', mediaType: 'image/png', dataBase64: 'AAAA' },
        ],
      },
    ];
    const built = buildDeepseekSearchMessages('sys', input);
    assert.deepEqual(built[1]?.content, [
      { type: 'text', text: `看看股价截图\n\n${DEEPSEEK_WEB_SEARCH_USER_TAIL}` },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ]);
    // 确认未原地修改入参
    assert.equal((input[0]!.content as Array<{ text?: string }>)[0]?.text, '看看股价截图');
  });

  test('附件缺失或无法读取时抛出明确的中文失败提示', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pet-mm-missing-'));
    try {
      const runtime = makeRuntime(home, async () => {
        throw new Error('should not fetch');
      });
      await runtime.store.save({
        service: 'custom',
        keys: { CUSTOM_API_KEY: 'sk-test' },
        profiles: { custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test/v1', model: 'gpt-4o' } },
      });
      const streamWithoutSink = createTextStream(runtime);
      await assert.rejects(
        collect(
          streamWithoutSink({
            provider: 'standalone',
            model: 'gpt-4o',
            messages: [{ role: 'user', content: [{ type: 'image', attachment: VALID_REF }] }],
          }),
        ),
        /图片附件读取失败，请重新发送图片。/,
      );

      const emptySink = createStandaloneAttachments(home);
      const streamWithEmptySink = createTextStream(runtime, emptySink);
      await assert.rejects(
        collect(
          streamWithEmptySink({
            provider: 'standalone',
            model: 'gpt-4o',
            messages: [{ role: 'user', content: [{ type: 'image', attachment: VALID_REF }] }],
          }),
        ),
        /图片附件读取失败，请重新发送图片。/,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('isUnsupportedVisionFailure 精确识别不支持识图的 HTTP 400 错误', () => {
    const oai400 = new OpenAI.BadRequestError(
      400,
      { message: 'unknown variant `image_url`, expected `text`' },
      '400 unknown variant `image_url`',
      new Headers(),
    );
    const ant400 = new Anthropic.BadRequestError(
      400,
      { error: { message: 'This model does not support image input' } },
      '400 This model does not support image input',
      new Headers(),
    );
    const generic400 = { status: 400, message: 'invalid type: sequence, expected a string' };
    const unrelated400 = { status: 400, message: 'max_tokens must be positive' };

    assert.equal(isUnsupportedVisionFailure(oai400, true), true);
    assert.equal(isUnsupportedVisionFailure(ant400, true), true);
    assert.equal(isUnsupportedVisionFailure(generic400, true), true);
    assert.equal(isUnsupportedVisionFailure(oai400, false), false, '未发图时不应判为识图不支持');
    assert.equal(isUnsupportedVisionFailure(unrelated400, true), false);
    assert.equal(isUnsupportedVisionFailure(unrelated400, true, 'https://api.deepseek.com'), true);
    assert.equal(isUnsupportedVisionFailure({ status: 500, message: 'image_url error' }, true), false);
  });

  test('端到端：发图遇到不支持识图的 400 返回友好中文指引，纯文本 400 保持原兜底文案', async () => {
    const home = mkdtempSync(join(tmpdir(), 'pet-mm-400-'));
    try {
      const attachments = createStandaloneAttachments(home);
      const [ref] = await attachments.saveImages([{ mediaType: 'image/png', data: makePng(16, 16) }]);
      const runtime = makeRuntime(home, async () => {
        return new Response(
          JSON.stringify({
            error: { message: 'Failed to deserialize: unknown variant `image_url`, expected `text`' },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      });
      await runtime.store.save({
        service: 'deepseek-official',
        webSearch: true,
        keys: { DEEPSEEK_API_KEY: 'ds-key' },
        profiles: {
          'deepseek-official': {
            protocol: 'openai-compatible',
            baseUrl: 'https://api.deepseek.com',
            model: 'deepseek-chat',
          },
        },
      });
      const stream = createTextStream(runtime, attachments);
      await assert.rejects(
        collect(
          stream({
            provider: 'standalone',
            model: 'deepseek-chat',
            allowWebSearch: true,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: '帮我看图' },
                  { type: 'image', attachment: ref! },
                ],
              },
            ],
          }),
        ),
        /当前对话模型不支持识图\/多模态（服务商返回 400）/,
      );

      // 未带图的 400 仍走通用失败提示
      await assert.rejects(
        collect(
          stream({
            provider: 'standalone',
            model: 'deepseek-chat',
            messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
          }),
        ),
        /Standalone AI request failed\. Check the endpoint and model settings\./,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
