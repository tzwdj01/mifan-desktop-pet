/**
 * OpenAI 兼容 ASR 实现的契约测试（src/host/voice/builtin-openai-asr.ts）。
 * 全程替身 fetch，不发起外部网络请求。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  buildOpenAiChatCompletionsUrl,
  buildOpenAiTranscriptionsUrl,
  createOpenAiAsrProvider,
  createSilentWavProbe,
  ensureOpenAiAsrProvider,
  loadSpeechTestProbeAudio,
  OPENAI_ASR_PROVIDER_ID,
  testOpenAiAsrConnection,
} from './builtin-openai-asr.ts';
import { resetSpeechProviders, resolveSpeechProvider } from './speech-registry.ts';
import { SpeechUnavailableError, validateSpeechProvider } from './speech-types.ts';

const AUDIO = new Uint8Array([1, 2, 3, 4]);

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

function stubFetch(respond: () => Response | Promise<Response>): { calls: FetchCall[]; restore: () => void } {
  const calls: FetchCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

afterEach(() => {
  resetSpeechProviders();
});

test('URL 归一化：支持根地址、/v1、子路径与完整端点', () => {
  assert.equal(buildOpenAiTranscriptionsUrl(''), '');
  assert.equal(buildOpenAiTranscriptionsUrl('https://example.com'), 'https://example.com/v1/audio/transcriptions');
  assert.equal(buildOpenAiTranscriptionsUrl('https://example.com/v1/'), 'https://example.com/v1/audio/transcriptions');
  assert.equal(
    buildOpenAiTranscriptionsUrl('https://example.com/openai/v1'),
    'https://example.com/openai/v1/audio/transcriptions',
  );
  assert.equal(
    buildOpenAiTranscriptionsUrl('https://example.com/v1/audio/transcriptions'),
    'https://example.com/v1/audio/transcriptions',
  );
  assert.throws(() => buildOpenAiTranscriptionsUrl('ftp://example.com/v1'));
});

test('声明：通过注册校验，id 为 openai-compatible', () => {
  const provider = createOpenAiAsrProvider({
    resolveConfig: () => ({ enabled: true, baseUrl: 'https://example.com/v1', model: 'whisper-1', apiKey: 'k' }),
  });
  assert.doesNotThrow(() => validateSpeechProvider(provider));
  assert.equal(provider.id, OPENAI_ASR_PROVIDER_ID);
});

test('未启用或缺少 Base URL：按不可用抛 SpeechUnavailableError 且不发请求', async () => {
  const stub = stubFetch(() => new Response(JSON.stringify({ text: 'ok' }), { status: 200 }));
  try {
    const disabled = createOpenAiAsrProvider({
      resolveConfig: () => ({ enabled: false, baseUrl: 'https://example.com/v1', model: 'whisper-1', apiKey: 'k' }),
    });
    await assert.rejects(
      () => disabled.transcribe({ audio: AUDIO }),
      (err: unknown) => err instanceof SpeechUnavailableError,
    );

    const noUrl = createOpenAiAsrProvider({
      resolveConfig: () => ({ enabled: true, baseUrl: '   ', model: 'whisper-1', apiKey: 'k' }),
    });
    await assert.rejects(
      () => noUrl.transcribe({ audio: AUDIO }),
      (err: unknown) => err instanceof SpeechUnavailableError,
    );
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test('成功转写：multipart 提交 file+model，并返回 trimmed text', async () => {
  const stub = stubFetch(() => new Response(JSON.stringify({ text: '  喂米饭吃鱼干  ' }), { status: 200 }));
  try {
    const provider = createOpenAiAsrProvider({
      resolveConfig: () => ({
        enabled: true,
        baseUrl: 'https://example.com/v1',
        model: 'whisper-large-v3',
        apiKey: 'secret-token',
      }),
    });
    const text = await provider.transcribe({ audio: AUDIO });
    assert.equal(text, '喂米饭吃鱼干');
    const call = stub.calls[0];
    assert.equal(call?.url, 'https://example.com/v1/audio/transcriptions');
    assert.equal((call?.init.headers as Record<string, string>).authorization, 'Bearer secret-token');
    assert.equal(call?.init.body instanceof FormData, true);
    const form = call?.init.body as FormData;
    assert.equal(form.has('file'), true);
    assert.equal(form.get('model'), 'whisper-large-v3');
  } finally {
    stub.restore();
  }
});

test('本地无密钥服务端：空 apiKey 时不带 authorization 头仍可正常请求', async () => {
  const stub = stubFetch(() => new Response(JSON.stringify({ text: '喵' }), { status: 200 }));
  try {
    const provider = createOpenAiAsrProvider({
      resolveConfig: () => ({ enabled: true, baseUrl: 'http://127.0.0.1:8000/v1', model: '', apiKey: '' }),
    });
    assert.equal(await provider.transcribe({ audio: AUDIO }), '喵');
    const headers = stub.calls[0]?.init.headers as Record<string, string>;
    assert.equal('authorization' in headers, false);
    assert.equal((stub.calls[0]?.init.body as FormData).get('model'), 'whisper-1');
  } finally {
    stub.restore();
  }
});

test('异常响应：HTTP 错误或缺少 text 字段均抛错', async () => {
  const stubErr = stubFetch(() => new Response('model not found', { status: 404 }));
  try {
    const provider = createOpenAiAsrProvider({
      resolveConfig: () => ({ enabled: true, baseUrl: 'https://example.com/v1', model: 'bad', apiKey: 'k' }),
    });
    await assert.rejects(() => provider.transcribe({ audio: AUDIO }), /404/);
  } finally {
    stubErr.restore();
  }

  const stubBadBody = stubFetch(() => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  try {
    const provider = createOpenAiAsrProvider({
      resolveConfig: () => ({ enabled: true, baseUrl: 'https://example.com/v1', model: 'm', apiKey: 'k' }),
    });
    await assert.rejects(() => provider.transcribe({ audio: AUDIO }), /invalid body/);
  } finally {
    stubBadBody.restore();
  }
});

test('ensure 注册幂等且探测 WAV 合法并覆盖连通测试结果', async () => {
  const probe = createSilentWavProbe();
  assert.equal(String.fromCharCode(...probe.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...probe.slice(8, 12)), 'WAVE');

  ensureOpenAiAsrProvider({
    resolveConfig: () => ({ enabled: true, baseUrl: 'https://example.com/v1', model: 'whisper-1', apiKey: 'k' }),
  });
  const first = resolveSpeechProvider(OPENAI_ASR_PROVIDER_ID);
  assert.ok(first);
  ensureOpenAiAsrProvider({
    resolveConfig: () => ({ enabled: false, baseUrl: '', model: '', apiKey: '' }),
  });
  assert.equal(resolveSpeechProvider(OPENAI_ASR_PROVIDER_ID), first);

  const okStub = stubFetch(() => new Response(JSON.stringify({ text: '' }), { status: 200 }));
  try {
    const okRes = await testOpenAiAsrConnection({
      baseUrl: 'https://example.com/v1',
      model: 'whisper-1',
      apiKey: 'secret',
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 200);
  } finally {
    okStub.restore();
  }

  const authStub = stubFetch(() => new Response('Unauthorized', { status: 401 }));
  try {
    const authRes = await testOpenAiAsrConnection({
      baseUrl: 'https://example.com/v1',
      model: 'whisper-1',
      apiKey: 'wrong',
    });
    assert.equal(authRes.ok, false);
    assert.equal(authRes.status, 401);
    assert.match(authRes.message, /鉴权失败/);
  } finally {
    authStub.restore();
  }
});

test('chat-audio 协议：发送纯 input_audio JSON 且自动识别语音探针并打脱敏日志', async () => {
  assert.equal(
    buildOpenAiChatCompletionsUrl('https://api.xiaomimimo.com/v1'),
    'https://api.xiaomimimo.com/v1/chat/completions',
  );
  const probe = loadSpeechTestProbeAudio();
  assert.equal(String.fromCharCode(...probe.slice(0, 4)), 'RIFF');
  assert.ok(probe.byteLength > 4000, 'asr-probe.wav 应为包含语音的非空真实 WAV');

  const logs: string[] = [];
  const stub = stubFetch(
    () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '  你好，米饭。  ', role: 'assistant' } }],
        }),
        { status: 200 },
      ),
  );
  try {
    const provider = createOpenAiAsrProvider({
      log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
      resolveConfig: () => ({
        enabled: true,
        protocol: 'chat-audio',
        baseUrl: 'https://api.xiaomimimo.com/v1',
        model: 'mimo-v2.5-asr',
        apiKey: 'top-secret-mimo-key',
      }),
    });
    const text = await provider.transcribe({ audio: probe });
    assert.equal(text, '你好，米饭。');
    const call = stub.calls[0];
    assert.equal(call?.url, 'https://api.xiaomimimo.com/v1/chat/completions');
    const reqJson = JSON.parse(String(call?.init.body)) as {
      model: string;
      messages: Array<{
        role: string;
        content: Array<{ type: string; input_audio?: { data: string; format: string } }>;
      }>;
    };
    assert.equal(reqJson.model, 'mimo-v2.5-asr');
    assert.equal(reqJson.messages.length, 1);
    assert.equal(reqJson.messages[0]?.role, 'user');
    // 关键约束：绝不能夹带 text 分段（MiMo 网关会对 text part 报 400）
    assert.equal(reqJson.messages[0]?.content.length, 1);
    assert.equal(reqJson.messages[0]?.content[0]?.type, 'input_audio');
    assert.equal(reqJson.messages[0]?.content[0]?.input_audio?.format, 'wav');
    // 日志绝不泄露 API Key
    assert.ok(logs.some((l) => l.includes('protocol=chat-audio') && l.includes('status=200')));
    assert.equal(logs.join('\n').includes('top-secret-mimo-key'), false);

    const testRes = await testOpenAiAsrConnection({
      protocol: 'chat-audio',
      baseUrl: 'https://api.xiaomimimo.com/v1',
      model: 'mimo-v2.5-asr',
      apiKey: 'top-secret-mimo-key',
    });
    assert.equal(testRes.ok, true);
    assert.match(testRes.message, /你好，米饭。/);
  } finally {
    stub.restore();
  }
});

test('诊断引导：DeepSeek 404 / MiMo 错用 transcriptions 均给出可操作提示，填写独立地址时无 Key 不借用', async () => {
  const dsStub = stubFetch(() => new Response('Not Found', { status: 404 }));
  try {
    const dsRes = await testOpenAiAsrConnection({
      protocol: 'transcriptions',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'whisper-1',
      apiKey: 'ds-key',
    });
    assert.equal(dsRes.ok, false);
    assert.match(dsRes.message, /DeepSeek 官方目前不提供语音识别/);
  } finally {
    dsStub.restore();
  }

  const mimoWrongProto = stubFetch(() => new Response('Not Found', { status: 404 }));
  try {
    const res = await testOpenAiAsrConnection({
      protocol: 'transcriptions',
      baseUrl: 'https://api.xiaomimimo.com/v1',
      model: 'mimo-v2.5-asr',
      apiKey: 'mimo-key',
    });
    assert.equal(res.ok, false);
    assert.match(res.message, /Chat Audio/);
  } finally {
    mimoWrongProto.restore();
  }

  // 非本地 HTTPS 端点缺少独立 Key 时明确阻止并返回原因，不发空头请求
  const blockedRes = await testOpenAiAsrConnection({
    protocol: 'chat-audio',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    model: 'mimo-v2.5-asr',
    apiKey: '',
  });
  assert.equal(blockedRes.ok, false);
  assert.match(blockedRes.message, /独立 API Key/);
});
