import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStandaloneAi } from './ai-provider.ts';
import { isolatedFetch } from './ai-transport.ts';
import { DEFAULT_AI_SETTINGS } from './ai-config.ts';

const silent = { info() {}, warn() {}, error() {}, debug() {} };
/** 自定义服务商的基线 profile：各用例只改其中一项。 */
const customProfile: { protocol: 'openai-compatible' | 'anthropic'; baseUrl: string; model: string } = {
  protocol: 'openai-compatible',
  baseUrl: 'https://example.test/v1',
  model: 'test-model',
};
const config = {
  service: 'custom' as const,
  keys: { CUSTOM_API_KEY: 'test-secret' },
  profiles: { custom: customProfile },
};
/** 改当前服务商 profile 的补丁；profile 是整份替换，改动项必须写全其余字段。 */
const profilePatch = (patch: Partial<typeof customProfile>) => ({
  ...config,
  profiles: { custom: { ...customProfile, ...patch } },
});
const options = {
  provider: 'standalone',
  model: 'test-model',
  system: 'system',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }],
};
const collect = async (stream: AsyncIterable<{ text: string }>) => {
  const result: string[] = [];
  for await (const part of stream) result.push(part.text);
  return result.join('');
};

test('disabled model selection cannot be overridden; metadata and saves make no API calls', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-'));
  let calls = 0;
  const ai = createStandaloneAi(home, silent, {
    fetch: async () => {
      calls++;
      throw new Error('must not call');
    },
  });
  try {
    assert.deepEqual(ai.currentSelection(), { provider: 'standalone', model: '' });
    assert.deepEqual(ai.listProviders(), []);
    assert.deepEqual(await ai.listModels('standalone'), []);
    assert.equal(await ai.resolveModelInfo(), undefined);
    await assert.rejects(collect(ai.stream(options)), /not ready/);
    await ai.saveSettings(config);
    assert.equal(ai.isReady(), true);
    assert.deepEqual(ai.currentSelection(), { provider: 'standalone', model: 'test-model' });
    assert.equal((await ai.listModels('standalone'))[0].id, 'test-model');
    assert.equal((await ai.resolveModelInfo('standalone', 'test-model'))?.id, 'test-model');
    assert.equal(await ai.resolveModelInfo('other', 'test-model'), undefined);
    await assert.rejects(collect(ai.stream({ ...options, provider: 'other' })), /selection/);
    await assert.rejects(collect(ai.stream({ ...options, model: 'other' })), /selection/);
    assert.equal(calls, 0);
    ai.dispose();
    assert.equal(ai.isReady(), false);
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

test('official OpenAI SDK extracts fragmented text once, maps text history and pins transport', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-'));
  let request: RequestInit | undefined;
  let address = '';
  const ai = createStandaloneAi(home, silent, {
    fetch: async (url, init) => {
      address = String(url);
      request = init;
      const chunks = [
        { choices: [{ index: 0, delta: { content: 'hel', reasoning_content: 'secret-reasoning' } }] },
        { choices: [{ index: 0, delta: { content: 'lo' } }] },
      ];
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  try {
    await ai.saveSettings(config);
    assert.equal(await collect(ai.stream(options)), 'hello');
    assert.equal(address, 'https://example.test/v1/chat/completions');
    assert.equal(request?.redirect, 'error');
    const body = JSON.parse(String(request?.body));
    assert.equal(body.max_tokens, 1024);
    assert.deepEqual(body.messages, [
      { role: 'system', content: 'system' },
      { role: 'user', content: 'hello' },
    ]);
    const headers = new Headers(request?.headers);
    assert.equal(headers.get('authorization'), 'Bearer test-secret');
    assert.equal(headers.has('openai-organization'), false);
    assert.equal(JSON.stringify(body).includes('source'), false);
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

async function fixture(
  run: (ai: ReturnType<typeof createStandaloneAi>, home: string) => Promise<void>,
  fetcher: typeof fetch,
  protocol: 'openai-compatible' | 'anthropic' = 'openai-compatible',
) {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-'));
  const ai = createStandaloneAi(home, silent, { fetch: fetcher });
  try {
    await ai.saveSettings(profilePatch({ protocol }));
    await run(ai, home);
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
}
test('设置视图带服务商目录；切换服务商回填该家 profile，余额跟着服务商走', async () => {
  await fixture(
    async (ai) => {
      const catalog = (ai.getSettings() as unknown as { services: Array<{ id: string }> }).services;
      assert.deepEqual(
        catalog.map((entry) => entry.id),
        ['custom', 'deepseek-official', 'opencode-go', 'commandcode'],
        '前端靠这份目录渲染下拉，不能漏项',
      );
      assert.equal(ai.balanceAuth().provider, 'custom', '默认是自定义，余额在名录外');
      await ai.saveSettings({ service: 'opencode-go', keys: { OPENCODE_GO_API_KEY: 'go-key' } });
      const settings = ai.getSettings();
      assert.equal(settings.service, 'opencode-go');
      assert.equal(settings.baseUrl, 'https://opencode.ai/inference/go/openai/v1');
      assert.equal(settings.protocol, 'openai-compatible');
      assert.equal(settings.model, '', '该家还没选过模型');
      assert.equal(ai.balanceAuth().provider, 'opencode-go');
      assert.equal(ai.balanceAuth().apiKey, 'go-key');
      // 切回自定义，别家那把密钥与地址都还在
      await ai.saveSettings({ service: 'custom' });
      assert.equal(ai.getSettings().baseUrl, 'https://example.test/v1');
      assert.equal(ai.balanceAuth().apiKey, 'test-secret');
    },
    async () => new Response(''),
  );
});

test('opencode Go 的请求带稳定的会话头，其他地址不带', async () => {
  const seen: Array<string | null> = [];
  await fixture(
    async (ai) => {
      await ai.saveSettings({
        service: 'opencode-go',
        keys: { OPENCODE_GO_API_KEY: 'go-key' },
        profiles: {
          'opencode-go': {
            protocol: 'openai-compatible',
            baseUrl: 'https://opencode.ai/inference/go/openai/v1',
            model: 'glm-5.3',
          },
        },
      });
      assert.equal(await collect(ai.stream({ ...options, model: 'glm-5.3' })), 'hello');
      assert.equal(await collect(ai.stream({ ...options, model: 'glm-5.3' })), 'hello');
    },
    async (_url, init) => {
      seen.push(new Headers(init?.headers).get('x-opencode-session'));
      return openAiResponse('hello');
    },
  );
  assert.equal(seen.length, 2);
  assert.ok(seen[0] && seen[1], '缺这个头 opencode 会直接 400');
  assert.equal(seen[0], seen[1], '同一进程内会话 ID 必须稳定');

  // 自定义端点不许多带我们的会话 ID：那是给 opencode 的路由信息。
  await fixture(
    async (ai) => {
      assert.equal(await collect(ai.stream(options)), 'hello');
    },
    async (_url, init) => {
      assert.equal(new Headers(init?.headers).has('x-opencode-session'), false);
      return openAiResponse('hello');
    },
  );
});

const openAiResponse = (content: string) =>
  new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });

test('auth failures are fixed/redacted and pause until explicit save, without SDK retries', async () => {
  let calls = 0;
  await fixture(
    async (ai) => {
      await assert.rejects(
        collect(ai.stream(options)),
        /^Error: Standalone AI authentication failed\. Check credentials and save settings again\.$/,
      );
      assert.equal(ai.isReady(), false);
      assert.equal(ai.currentSelection().model, '');
      await assert.rejects(collect(ai.stream(options)), /not ready/);
      assert.equal(calls, 1);
      await ai.saveSettings({});
      assert.equal(ai.isReady(), true);
    },
    async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: 'test-secret https://u:p@evil' } }), { status: 401 });
    },
  );
});

test('remote rate limits and API failures never reflect raw response text', async () => {
  for (const status of [429, 400, 500]) {
    await fixture(
      async (ai) => {
        await assert.rejects(
          collect(ai.stream(options)),
          status === 429
            ? /provider rate limit/
            : /^Error: Standalone AI request failed\. Check the endpoint and model settings\.$/,
        );
        assert.equal(ai.isReady(), true);
      },
      async () => new Response('test-secret', { status }),
    );
  }
});

test('input, empty/nontext output, and response output caps are enforced before/while streaming', async () => {
  await fixture(
    async (ai) => {
      for (const patch of [
        { messages: [] },
        { messages: [{ role: 'user', content: [{ type: 'text', text: 123 }] }] },
        { system: 'x'.repeat(32768) },
        { messages: [{ role: 'assistant', content: 'invalid' }] },
      ]) {
        await assert.rejects(collect(ai.stream({ ...options, ...patch })), /input|limits/);
      }
      await assert.rejects(collect(ai.stream(options)), /returned no text/);
    },
    async () => openAiResponse(''),
  );
  await fixture(
    async (ai) => {
      await assert.rejects(collect(ai.stream(options)), /response exceeds limits/);
    },
    async () => openAiResponse('x'.repeat(16385)),
  );
});

test('text history ignores nontext/source data and keeps plain text blocks', async () => {
  await fixture(
    async (ai) => {
      const history = [
        {
          role: 'user',
          content: [
            { type: 'image', data: 'not-sent' },
            { type: 'text', text: 'first' },
          ],
        },
        { role: 'assistant', content: 'reply' },
        ...options.messages,
      ];
      assert.equal(await collect(ai.stream({ ...options, messages: history })), 'ok');
    },
    async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(JSON.stringify(body).includes('not-sent'), false);
      assert.equal(JSON.stringify(body).includes('first'), true);
      return openAiResponse('ok');
    },
    'openai-compatible',
  );
});

test('abort, save changes, and dispose cancel in-flight requests; concurrency stays bounded', async () => {
  for (const mode of ['abort', 'save', 'dispose']) {
    let started!: () => void;
    const start = new Promise<void>((resolve) => {
      started = resolve;
    });
    await fixture(
      async (ai) => {
        const controller = new AbortController();
        const outcome = collect(ai.stream({ ...options, signal: controller.signal }));
        const rejected = assert.rejects(outcome, /cancelled|timed out/);
        await start;
        await assert.rejects(collect(ai.stream(options)), /busy/);
        if (mode === 'abort') controller.abort();
        if (mode === 'save') await ai.saveSettings({ clearKey: true });
        if (mode === 'dispose') ai.dispose();
        await rejected;
        if (mode !== 'abort') assert.equal(ai.isReady(), false);
        if (mode === 'dispose') await assert.rejects(ai.saveSettings({}), /disposed/);
      },
      async (_url, init) => {
        started();
        return await new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('test-secret')), { once: true }),
        );
      },
    );
  }
});

test('wall-clock timeout also bounds a transport ignoring cancellation', async () => {
  await fixture(
    async (ai) => {
      await ai.saveSettings({ timeoutMs: 1000 });
      await assert.rejects(collect(ai.stream(options)), /timed out/);
    },
    async () => await new Promise<Response>(() => {}),
  );
});

test('Anthropic protocol uses explicit key, adaptive Opus without sampling, ignores thinking and refuses cleanly', async () => {
  for (const refused of [false, true]) {
    await fixture(
      async (ai) => {
        await ai.saveSettings(
          profilePatch({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' }),
        );
        const stream = ai.stream({ ...options, model: 'claude-opus-5-5' });
        if (refused) await assert.rejects(collect(stream), /could not answer/);
        else assert.equal(await collect(stream), 'hello');
      },
      async (url, init) => {
        assert.equal(String(url), 'https://api.anthropic.com/v1/messages?beta=true');
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body.thinking, { type: 'adaptive' });
        assert.equal(body.temperature, undefined);
        assert.equal(body.fallbacks, 'default');
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('x-api-key'), 'test-secret');
        assert.equal(headers.has('authorization'), false);
        const events = [
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hel' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } },
          {
            type: 'message_delta',
            delta: { stop_reason: refused ? 'refusal' : 'end_turn' },
            usage: { output_tokens: 5 },
          },
        ];
        return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
      'anthropic',
    );
  }
});

test('redirects are disabled and unexpected SDK endpoints are rejected; custom Anthropic has no beta', async () => {
  const settings = { ...DEFAULT_AI_SETTINGS, baseUrl: 'https://example.test/v1', apiKey: 'test-secret' };
  let calls = 0;
  const transport = isolatedFetch(settings, async () => {
    calls++;
    return new Response('');
  });
  await assert.rejects(transport('https://evil.test', {}), /Unexpected/);
  assert.equal(calls, 0);
  await fixture(
    async (ai) => {
      await ai.saveSettings(profilePatch({ protocol: 'anthropic', model: 'custom-claude' }));
      await assert.rejects(collect(ai.stream({ ...options, model: 'custom-claude' })), /returned no text/);
    },
    async (_url, init) => {
      assert.equal(new Headers(init?.headers).has('anthropic-beta'), false);
      const body = JSON.parse(String(init?.body));
      assert.equal(body.thinking, undefined);
      assert.equal(body.fallbacks, undefined);
      return new Response('', { headers: { 'content-type': 'text/event-stream' } });
    },
    'anthropic',
  );
});

test('testConnection checks parameters and reports success or friendly error', async () => {
  await fixture(
    async (ai) => {
      assert.deepEqual(await ai.testConnection({ baseUrl: '', model: 'm', apiKey: 'k' }), {
        ok: false,
        message: '请先填写接口地址（Base URL）',
      });
      assert.deepEqual(await ai.testConnection({ baseUrl: 'https://example.test/v1', model: '', apiKey: 'k' }), {
        ok: false,
        message: '请先填写模型名称',
      });
      await ai.saveSettings({ clearKey: true });
      assert.deepEqual(await ai.testConnection({ baseUrl: 'https://example.test/v1', model: 'm', apiKey: '' }), {
        ok: false,
        message: '请先填写 API 密钥',
      });
      const success = await ai.testConnection({
        protocol: 'openai-compatible',
        baseUrl: 'https://example.test/v1',
        model: 'test-model',
        apiKey: 'test-key',
      });
      assert.equal(success.ok, true);
      assert.match(success.message, /连接成功/);
      assert.equal(success.reply, 'ok');
    },
    async () => {
      const chunk = { choices: [{ delta: { content: 'ok' }, index: 0 }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  );

  await fixture(
    async (ai) => {
      const failure = await ai.testConnection({
        protocol: 'openai-compatible',
        baseUrl: 'https://example.test/v1',
        model: 'test-model',
        apiKey: 'bad-key',
      });
      assert.equal(failure.ok, false);
      assert.match(failure.message, /401/);
    },
    async () => {
      return new Response('Unauthorized', { status: 401 });
    },
  );
});

test('asrConfig 与 testAsrConnection：asr.baseUrl 非空时绝不借用对话侧 cur.apiKey，留空且开启沿用时才整体借用', async () => {
  const seenCalls: Array<{ url: string; auth?: string }> = [];
  await fixture(
    async (ai) => {
      await ai.saveSettings({
        service: 'deepseek-official',
        keys: { DEEPSEEK_API_KEY: 'chat-ds-secret' },
        profiles: {
          'deepseek-official': {
            protocol: 'openai-compatible',
            baseUrl: 'https://api.deepseek.com',
            model: 'deepseek-chat',
          },
        },
        asr: {
          enabled: true,
          useChatConfig: true,
          protocol: 'chat-audio',
          baseUrl: 'https://api.xiaomimimo.com/v1',
          model: 'mimo-v2.5-asr',
          apiKey: '',
        },
      });
      const isolated = ai.asrConfig();
      assert.equal(isolated.baseUrl, 'https://api.xiaomimimo.com/v1');
      assert.equal(isolated.protocol, 'chat-audio');
      // 关键断言：asr.baseUrl 非空时绝不借用对话 Key！
      assert.equal(isolated.apiKey, '');
      assert.equal(isolated.missingExplicitKey, true);

      const draftTest = await ai.testAsrConnection({
        baseUrl: 'https://api.xiaomimimo.com/v1',
        model: 'mimo-v2.5-asr',
        protocol: 'chat-audio',
        useChatConfig: true,
      });
      assert.equal(draftTest.ok, false);
      assert.match(draftTest.message, /独立 API Key/);
      assert.equal(seenCalls.length, 0);

      // 即使已为 MiMo 保存过 asr.apiKey，在草稿切换到不同域名且未填新 Key 时也不得把 MiMo 密钥发往新域名
      await ai.saveSettings({ asr: { apiKey: 'mimo-only-secret' } });
      const crossDraft = await ai.testAsrConnection({
        baseUrl: 'https://other-asr.example.test/v1',
        model: 'whisper-1',
        protocol: 'transcriptions',
        useChatConfig: true,
      });
      assert.equal(crossDraft.ok, false);
      assert.match(crossDraft.message, /独立 API Key/);
      assert.equal(seenCalls.length, 0);

      // 而清空 baseUrl 并启用 useChatConfig 时应借用当前对话服务 cur.apiKey 而非旧域名的 cur.asr.apiKey
      const borrowTest = await ai.testAsrConnection({
        baseUrl: '',
        model: 'whisper-1',
        protocol: 'transcriptions',
        useChatConfig: true,
      });
      assert.equal(borrowTest.ok, false);
      assert.match(borrowTest.message, /DeepSeek 官方目前不提供语音识别/);
      assert.deepEqual(seenCalls, [
        { url: 'https://api.deepseek.com/v1/audio/transcriptions', auth: 'Bearer chat-ds-secret' },
      ]);

      // 当 asr.baseUrl 留空且 useChatConfig=true 时，整体借用对话服务的 baseUrl + apiKey
      await ai.saveSettings({
        asr: {
          enabled: true,
          useChatConfig: true,
          protocol: 'transcriptions',
          baseUrl: '',
          model: 'whisper-1',
        },
      });
      const borrowed = ai.asrConfig();
      assert.equal(borrowed.baseUrl, 'https://api.deepseek.com');
      assert.equal(borrowed.apiKey, 'chat-ds-secret');
      assert.equal(borrowed.missingExplicitKey, false);

      // 验证 getSettings 下发后端 asrPresets（含 MiMo 预设）
      const settingsView = ai.getSettings() as { asrPresets?: Array<{ id: string; protocol: string }> };
      assert.ok(
        Array.isArray(settingsView.asrPresets) && settingsView.asrPresets.some((p) => p.id === 'mimo-official'),
      );
    },
    async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenCalls.push({ url: String(input), auth: headers.authorization ?? headers.Authorization });
      return new Response('Not Found', { status: 404 });
    },
  );
});

test('DeepSeek 官方对话按条件开启服务端联网搜索，并在 400 时优雅回落', async () => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const infoLogs: string[] = [];
  const warnLogs: string[] = [];
  let rejectWith400Once = false;
  let emitServerToolOnce = false;

  const home = mkdtempSync(join(tmpdir(), 'pet-ai-ws-'));
  const spyLogger = {
    info(msg: string) {
      infoLogs.push(msg);
    },
    warn(msg: string) {
      warnLogs.push(msg);
    },
    error() {},
    debug() {},
  };
  const ai = createStandaloneAi(home, spyLogger, {
    fetch: async (_url, init) => {
      capturedBodies.push(JSON.parse(String(init?.body)));
      if (rejectWith400Once) {
        rejectWith400Once = false;
        return new Response(JSON.stringify({ error: { message: 'unknown tool type deepseek_web_search' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (emitServerToolOnce) {
        emitServerToolOnce = false;
        const sseChunks = [
          {
            choices: [
              {
                index: 0,
                delta: {
                  server_tool_calls: [
                    {
                      calls: [{ action: { type: 'search', queries: ['英伟达 股价', 'NVDA stock price'] } }],
                    },
                  ],
                },
              },
            ],
          },
          { choices: [{ index: 0, delta: { content: '英伟达股价约156美元。' } }] },
        ];
        return new Response(sseChunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return openAiResponse('search-ok');
    },
  });

  try {
    await ai.saveSettings(profilePatch({ protocol: 'openai-compatible' }));
    const dsChat = async (model: string, allowWebSearch?: boolean) =>
      await collect(
        ai.stream({
          ...options,
          model,
          ...(allowWebSearch ? { allowWebSearch: true } : {}),
        }),
      );

    // 1. DeepSeek 官方 + webSearch=true + allowWebSearch=true (deepseek-flash) -> 带 tools、不传 thinking、max_tokens >= 4096，且记录 toolCalls/queries
    await ai.saveSettings({
      service: 'deepseek-official',
      webSearch: true,
      keys: { DEEPSEEK_API_KEY: 'ds-search-secret' },
      profiles: {
        'deepseek-official': {
          protocol: 'openai-compatible',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-flash',
        },
      },
    });
    emitServerToolOnce = true;
    assert.equal(await dsChat('deepseek-flash', true), '英伟达股价约156美元。');
    const flashBody = capturedBodies[capturedBodies.length - 1]!;
    assert.deepEqual(flashBody.tools, [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }]);
    assert.equal('thinking' in flashBody, false);
    assert.ok(Number(flashBody.max_tokens) >= 4096);
    const flashMessages = flashBody.messages as Array<{ role: string; content: string }>;
    assert.match(flashMessages[0].content, /deepseek_web_search/);
    const flashLastUser = flashMessages[flashMessages.length - 1]!;
    assert.equal(flashLastUser.role, 'user');
    assert.match(flashLastUser.content, /\[系统联网核查\]/);
    assert.match(flashLastUser.content, /deepseek_web_search/);
    const doneLog1 = infoLogs.filter((l) => l.includes('webSearch=done')).pop() ?? '';
    assert.match(doneLog1, /toolCalls=1/);
    assert.match(doneLog1, /fallback=false/);
    assert.match(doneLog1, /queries=.*英伟达 股价/);

    // 2. 不传 allowWebSearch（如碎碎念）-> 不带 tools 与 thinking，且保持 max_tokens=1024 与原 user 内容
    assert.equal(await dsChat('deepseek-flash', false), 'search-ok');
    const whisperBody = capturedBodies[capturedBodies.length - 1]!;
    assert.equal('tools' in whisperBody, false);
    assert.equal('thinking' in whisperBody, false);
    assert.equal(whisperBody.max_tokens, 1024);
    const whisperMsgs = whisperBody.messages as Array<{ role: string; content: string }>;
    assert.equal(whisperMsgs[whisperMsgs.length - 1]!.content, 'hello');

    // 3. deepseek-reasoner -> 带 tools、不带 thinking，且 max_tokens >= 4096
    await ai.saveSettings({
      profiles: {
        'deepseek-official': {
          protocol: 'openai-compatible',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-reasoner',
        },
      },
    });
    assert.equal(await dsChat('deepseek-reasoner', true), 'search-ok');
    const reasonerBody = capturedBodies[capturedBodies.length - 1]!;
    assert.deepEqual(reasonerBody.tools, [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }]);
    assert.equal('thinking' in reasonerBody, false);
    assert.ok(Number(reasonerBody.max_tokens) >= 4096);

    // 4. 关闭 webSearch -> 即使 allowWebSearch=true 也不带 tools，max_tokens=1024，且 user 无核查尾注
    await ai.saveSettings({ webSearch: false });
    assert.equal(await dsChat('deepseek-reasoner', true), 'search-ok');
    const disabledBody = capturedBodies[capturedBodies.length - 1]!;
    assert.equal('tools' in disabledBody, false);
    assert.equal(disabledBody.max_tokens, 1024);
    const disabledMsgs = disabledBody.messages as Array<{ role: string; content: string }>;
    assert.equal(disabledMsgs[disabledMsgs.length - 1]!.content, 'hello');

    // 5. 非 DeepSeek 端点即使 webSearch=true + allowWebSearch=true 也不带 tools，max_tokens=1024，且 user 无核查尾注
    await ai.saveSettings({ service: 'custom', webSearch: true });
    assert.equal(await dsChat('test-model', true), 'search-ok');
    const customBody = capturedBodies[capturedBodies.length - 1]!;
    assert.equal('tools' in customBody, false);
    assert.equal(customBody.max_tokens, 1024);
    const customMsgs = customBody.messages as Array<{ role: string; content: string }>;
    assert.equal(customMsgs[customMsgs.length - 1]!.content, 'hello');

    // 6. 服务端返回 HTTP 400（不支持 deepseek_web_search）-> 自动回落为普通请求（原 sys 与原 user）并记录 fallback=true
    await ai.saveSettings({
      service: 'deepseek-official',
      webSearch: true,
      profiles: {
        'deepseek-official': {
          protocol: 'openai-compatible',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-flash',
        },
      },
    });
    rejectWith400Once = true;
    const before = capturedBodies.length;
    assert.equal(await dsChat('deepseek-flash', true), 'search-ok');
    assert.equal(capturedBodies.length, before + 2);
    assert.ok('tools' in capturedBodies[before]);
    assert.equal('tools' in capturedBodies[before + 1], false);
    assert.equal('thinking' in capturedBodies[before + 1], false);
    assert.equal(capturedBodies[before + 1].max_tokens, 1024);
    const fallbackMsgs = capturedBodies[before + 1].messages as Array<{ role: string; content: string }>;
    assert.equal(fallbackMsgs[0].content, 'system');
    assert.equal(fallbackMsgs[fallbackMsgs.length - 1]!.content, 'hello');
    const doneLogFallback = infoLogs.filter((l) => l.includes('webSearch=done')).pop() ?? '';
    assert.match(doneLogFallback, /fallback=true/);
    assert.ok(warnLogs.some((l) => l.includes('webSearch=fallback')));
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});
