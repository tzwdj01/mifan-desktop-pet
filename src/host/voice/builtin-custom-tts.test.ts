/**
 * 自定义语音合成（TTS / 小米 MiMo / 音色克隆 / 缓存指纹 / 上传路由）的单元测试。
 * 全程替身 fetch 与真实临时目录，不发起外部网络请求。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { startRouter } from '../../app/router.ts';
import { createAiConfig } from '../../standalone/ai-config.ts';
import { createStandaloneAi } from '../../standalone/ai-provider.ts';
import { resolveEffectiveTts } from '../../standalone/ai-provider/create.ts';
import { MAX_REQUEST_BYTES, MAX_TTS_SAMPLE_REQUEST_BYTES } from '../../standalone/request-body.ts';
import { createRequestSecurity } from '../../standalone/request-security.ts';
import { listenStandaloneServer } from '../../standalone/server.ts';
import {
  BUILTIN_TTS_PRESETS,
  DEFAULT_TTS_STYLE_PROMPT,
  MIMO_TTS_VOICES,
  inferTtsProtocol,
} from '../../standalone/services.ts';
import { aiScript } from '../../standalone/settings-page/script/ai.ts';
import {
  CUSTOM_TTS_PROVIDER_ID,
  buildCustomTtsUrl,
  computeCustomTtsFingerprint,
  createCustomTtsProvider,
  ensureCustomTtsProvider,
  resolveMimoEffectiveModel,
  testCustomTtsSynthesis,
  type CustomTtsConfig,
} from './builtin-custom-tts.ts';
import { resetVoiceProviders, resolveVoice } from './registry.ts';
import { createVoiceService } from './speak.ts';
import { validateVoiceProvider } from './types.ts';

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

function stubFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>): {
  calls: FetchCall[];
  restore: () => void;
  fn: typeof fetch;
} {
  const calls: FetchCall[] = [];
  const original = globalThis.fetch;
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return respond(url, init);
  }) as typeof fetch;
  globalThis.fetch = fn;
  return {
    calls,
    fn,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function makeFakeWavBytes(tag = 1): Uint8Array {
  const buf = Buffer.alloc(48);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(40, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(4, 40);
  buf[44] = tag;
  return new Uint8Array(buf);
}

function makeFakeMp3Bytes(): Uint8Array {
  return new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb]);
}

const silentLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

afterEach(() => {
  resetVoiceProviders();
});

test('services.ts 导出 MiMo TTS 预设、音色表、风格指令与协议推导', () => {
  assert.deepEqual(
    BUILTIN_TTS_PRESETS.map((p) => p.id),
    ['mimo-token-plan', 'mimo-official', 'openai-speech'],
  );
  assert.equal(BUILTIN_TTS_PRESETS[0]?.baseUrl, 'https://token-plan-cn.xiaomimimo.com/v1');
  assert.equal(BUILTIN_TTS_PRESETS[1]?.baseUrl, 'https://api.xiaomimimo.com/v1');
  assert.deepEqual(MIMO_TTS_VOICES, ['mimo_default', '冰糖', '茉莉', 'Mia', 'Chloe', '苏打', '白桦']);
  assert.ok(DEFAULT_TTS_STYLE_PROMPT.length > 0);
  assert.equal(inferTtsProtocol('https://token-plan-cn.xiaomimimo.com/v1', 'mimo-v2.5-tts'), 'mimo-chat-audio');
  assert.equal(inferTtsProtocol('https://example.com/v1', 'tts-1'), 'openai-speech');
  assert.equal(inferTtsProtocol('', 'mimo-v2.5-tts'), 'mimo-chat-audio');
});

test('buildCustomTtsUrl 正确归一化各协议地址且不重复拼 /v1', () => {
  assert.equal(buildCustomTtsUrl('', 'mimo-chat-audio'), '');
  assert.equal(
    buildCustomTtsUrl('https://token-plan-cn.xiaomimimo.com/v1/', 'mimo-chat-audio'),
    'https://token-plan-cn.xiaomimimo.com/v1/chat/completions',
  );
  assert.equal(
    buildCustomTtsUrl('https://api.xiaomimimo.com', 'mimo-chat-audio'),
    'https://api.xiaomimimo.com/v1/chat/completions',
  );
  assert.equal(buildCustomTtsUrl('http://127.0.0.1:8880/v1', 'openai-speech'), 'http://127.0.0.1:8880/v1/audio/speech');
  assert.equal(
    buildCustomTtsUrl('http://127.0.0.1:8880/v1/audio/speech', 'openai-speech'),
    'http://127.0.0.1:8880/v1/audio/speech',
  );
  assert.throws(() => buildCustomTtsUrl('ftp://example.com/v1', 'openai-speech'));
});

test('MiMo 预设合成：发送 chat/completions + stylePrompt + audio 参数并解码 base64 音频', async () => {
  const expectedAudio = makeFakeWavBytes(42);
  const stub = stubFetch(
    () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { audio: { data: Buffer.from(expectedAudio).toString('base64') } } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  );
  try {
    const provider = createCustomTtsProvider({
      resolveConfig: () => ({
        enabled: true,
        protocol: 'mimo-chat-audio',
        baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
        model: 'mimo-v2.5-tts',
        voice: '冰糖',
        stylePrompt: '用温柔软萌的语气说话',
        referenceAudioPath: '',
        format: 'wav',
        apiKey: 'mimo-secret',
      }),
      fetchImpl: stub.fn,
    });
    assert.doesNotThrow(() => validateVoiceProvider(provider));
    assert.equal(provider.id, CUSTOM_TTS_PROVIDER_ID);
    assert.equal(provider.format, 'wav');

    const bytes = await provider.synthesize({ text: '你好呀', voice: 'default', rate: 0 });
    assert.deepEqual(bytes, expectedAudio);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0]?.url, 'https://token-plan-cn.xiaomimimo.com/v1/chat/completions');
    assert.equal((stub.calls[0]?.init.headers as Record<string, string>).authorization, 'Bearer mimo-secret');
    const body = JSON.parse(String(stub.calls[0]?.init.body));
    assert.deepEqual(body, {
      model: 'mimo-v2.5-tts',
      messages: [
        { role: 'user', content: '用温柔软萌的语气说话' },
        { role: 'assistant', content: '你好呀' },
      ],
      audio: { format: 'wav', voice: '冰糖' },
    });
  } finally {
    stub.restore();
  }
});

test('MiMo 音色克隆：读取本地参考音频并生成 data:audio/...;base64,... 作为 audio.voice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mifan-tts-clone-'));
  const wavFile = join(dir, 'ref.wav');
  const refBytes = makeFakeWavBytes(9);
  writeFileSync(wavFile, refBytes);
  const outAudio = makeFakeMp3Bytes();
  const stub = stubFetch(
    () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { audio: { data: Buffer.from(outAudio).toString('base64') } } }],
        }),
        { status: 200 },
      ),
  );
  try {
    const provider = createCustomTtsProvider({
      resolveConfig: () => ({
        enabled: true,
        protocol: 'mimo-chat-audio',
        baseUrl: 'https://api.xiaomimimo.com/v1',
        model: 'mimo-v2.5-tts',
        voice: '__clone__',
        stylePrompt: '',
        referenceAudioPath: wavFile,
        format: 'mp3',
        apiKey: 'clone-key',
      }),
      fetchImpl: stub.fn,
    });
    assert.equal(provider.format, 'mp3');
    const result = await provider.synthesize({ text: '克隆测试', voice: 'default', rate: 0 });
    assert.deepEqual(result, outAudio);
    const body = JSON.parse(String(stub.calls[0]?.init.body));
    assert.equal(body.model, 'mimo-v2.5-tts-voiceclone');
    assert.equal(body.messages.length, 1);
    assert.deepEqual(body.messages[0], { role: 'assistant', content: '克隆测试' });
    assert.equal(body.audio.format, 'mp3');
    assert.equal(body.audio.voice, `data:audio/wav;base64,${Buffer.from(refBytes).toString('base64')}`);
  } finally {
    stub.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OpenAI /v1/audio/speech：回环地址允许空密钥，远端空密钥直接拒绝', async () => {
  const audioBytes = makeFakeMp3Bytes();
  const stub = stubFetch(() => new Response(Buffer.from(audioBytes), { status: 200 }));
  try {
    const localCfg: CustomTtsConfig = {
      enabled: true,
      protocol: 'openai-speech',
      baseUrl: 'http://127.0.0.1:8880/v1',
      model: 'kokoro',
      voice: 'af_bella',
      stylePrompt: '',
      referenceAudioPath: '',
      format: 'mp3',
      apiKey: '',
    };
    const res = await testCustomTtsSynthesis(localCfg, '本机回环测试', stub.fn);
    assert.equal(res.ok, true);
    assert.equal(res.contentType, 'audio/mpeg');
    assert.equal(res.audioBase64, Buffer.from(audioBytes).toString('base64'));
    assert.equal(stub.calls[0]?.url, 'http://127.0.0.1:8880/v1/audio/speech');
    assert.equal('authorization' in (stub.calls[0]?.init.headers as Record<string, string>), false);
    assert.deepEqual(JSON.parse(String(stub.calls[0]?.init.body)), {
      model: 'kokoro',
      input: '本机回环测试',
      voice: 'af_bella',
      response_format: 'mp3',
    });

    const remoteFail = await testCustomTtsSynthesis(
      { ...localCfg, baseUrl: 'https://api.openai.com/v1' },
      '远端缺密钥',
      stub.fn,
    );
    assert.equal(remoteFail.ok, false);
    assert.equal(stub.calls.length, 1, '远端缺密钥不得发请求');
  } finally {
    stub.restore();
  }
});

test('useAsrConfig 复用与跨站隔离，以及旧 standalone-ai.json 平滑迁移', async () => {
  const home = mkdtempSync(join(tmpdir(), 'mifan-tts-cfg-'));
  try {
    const dataDir = join(home, 'dsh-pet');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(dataDir, 'standalone-ai.json'),
      JSON.stringify({
        service: 'custom',
        keys: {
          DEEPSEEK_API_KEY: '',
          OPENCODE_GO_API_KEY: '',
          COMMANDCODE_API_KEY: '',
          CUSTOM_API_KEY: 'chat-secret',
        },
        profiles: {
          custom: { protocol: 'openai-compatible', baseUrl: 'https://chat.example.test/v1', model: 'm' },
          'deepseek-official': { protocol: 'openai-compatible', baseUrl: 'https://api.deepseek.com', model: '' },
          'opencode-go': {
            protocol: 'openai-compatible',
            baseUrl: 'https://opencode.ai/inference/go/openai/v1',
            model: '',
          },
          commandcode: { protocol: 'openai-compatible', baseUrl: 'https://api.commandcode.ai/provider/v1', model: '' },
        },
        maxTokens: 1024,
        timeoutMs: 30000,
        deepseekApiKey: '',
        asr: {
          enabled: true,
          protocol: 'chat-audio',
          useChatConfig: false,
          baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
          model: 'mimo-v2.5-asr',
          apiKey: 'mimo-asr-key',
        },
        webSearch: true,
        automaticWhispers: false,
        whisperIntervalSec: 300,
        enabled: true,
      }),
    );

    const store = createAiConfig(home);
    assert.equal(store.publicSettings().tts.enabled, false);
    assert.equal(store.publicSettings().tts.useAsrConfig, true);
    assert.equal(store.publicSettings().tts.model, 'mimo-v2.5-tts');

    // 留空 baseUrl 且 useAsrConfig=true -> 借用 ASR baseUrl 与 apiKey
    const borrowed = resolveEffectiveTts(store.current());
    assert.equal(borrowed.baseUrl, 'https://token-plan-cn.xiaomimimo.com/v1');
    assert.equal(borrowed.apiKey, 'mimo-asr-key');

    // 显式填写与 ASR 不同域名 -> 绝不借用 ASR 密钥
    const crossSite = resolveEffectiveTts(store.current(), {
      baseUrl: 'https://other-tts.example.test/v1',
    });
    assert.equal(crossSite.apiKey, '');
    assert.equal(crossSite.missingExplicitKey, true);

    // 独立密钥保存与 clearTtsKey / clearTtsSample
    await store.save({
      tts: {
        enabled: true,
        apiKey: 'tts-only-key',
        referenceAudioPath: '/tmp/sample.wav',
      },
    });
    assert.equal(store.publicSettings().tts.hasKey, true);
    assert.equal('apiKey' in store.publicSettings().tts, false);
    await store.save({ tts: { apiKey: '' } });
    assert.equal(store.publicSettings().tts.hasKey, true, '空串保存不得抹掉已有 TTS Key');
    await store.save({ clearTtsKey: true, clearTtsSample: true });
    assert.equal(store.publicSettings().tts.hasKey, false);
    assert.equal(store.publicSettings().tts.referenceAudioPath, '');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('cacheFingerprint 失效机制：配置或参考音频变动时立即绕过旧缓存重新合成', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mifan-tts-cache-'));
  const refPath = join(root, 'sample.wav');
  writeFileSync(refPath, makeFakeWavBytes(1));

  let cfg: CustomTtsConfig = {
    enabled: true,
    protocol: 'mimo-chat-audio',
    baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
    model: 'mimo-v2.5-tts',
    voice: '冰糖',
    stylePrompt: '软萌',
    referenceAudioPath: refPath,
    format: 'wav',
    apiKey: 'k',
  };
  let synthCalls = 0;
  const stub = stubFetch(() => {
    synthCalls += 1;
    const audio = makeFakeWavBytes(synthCalls);
    return new Response(
      JSON.stringify({
        choices: [{ message: { audio: { data: Buffer.from(audio).toString('base64') } } }],
      }),
      { status: 200 },
    );
  });

  try {
    ensureCustomTtsProvider({ resolveConfig: () => cfg, fetchImpl: stub.fn });
    assert.ok(resolveVoice('custom-tts/default'));
    const svc = createVoiceService({ userRoot: root, configuredVoice: () => 'custom-tts/default' });

    const r1 = await svc.speak({ text: '早安呀' });
    assert.equal(r1.ok, true);
    assert.equal(synthCalls, 1);

    // 同配置第二次命中缓存
    const r2 = await svc.speak({ text: '早安呀' });
    assert.equal(r2.ok, true);
    assert.equal(synthCalls, 1);

    // 修改 voice -> 立即失效缓存
    cfg = { ...cfg, voice: '茉莉' };
    const r3 = await svc.speak({ text: '早安呀' });
    assert.equal(r3.ok, true);
    assert.equal(synthCalls, 2);

    // 修改 stylePrompt -> 立即失效缓存
    cfg = { ...cfg, stylePrompt: '元气满满' };
    const r4 = await svc.speak({ text: '早安呀' });
    assert.equal(r4.ok, true);
    assert.equal(synthCalls, 3);

    // 修改参考音频文件内容 -> 立即失效缓存
    writeFileSync(refPath, makeFakeWavBytes(99));
    const r5 = await svc.speak({ text: '早安呀' });
    assert.equal(r5.ok, true);
    assert.equal(synthCalls, 4);

    // validateVoiceProvider 拒绝非函数 cacheFingerprint
    assert.throws(
      () =>
        validateVoiceProvider({
          id: 'bad-fp',
          name: 'Bad',
          voices: [{ id: 'v', name: 'V' }],
          cacheFingerprint: 'not-a-fn',
          synthesize: async () => new Uint8Array([1]),
        }),
      TypeError,
    );
  } finally {
    stub.restore();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test('POST /standalone-ai/tts-sample 与 /standalone-ai/test-tts 在 listener 与 router 均可正常路由并限长', async () => {
  const home = mkdtempSync(join(tmpdir(), 'mifan-tts-http-'));
  const wav = makeFakeWavBytes(7);
  const expectedHash = createHash('sha256').update(wav).digest('hex').slice(0, 12);
  const outAudio = makeFakeWavBytes(8);
  const upstreamFetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { audio: { data: Buffer.from(outAudio).toString('base64') } } }],
      }),
      { status: 200 },
    )) as typeof fetch;
  const ai = createStandaloneAi(home, silentLogger, { fetch: upstreamFetch });
  const sec1 = createRequestSecurity();
  const sec2 = createRequestSecurity();
  const srv = await listenStandaloneServer({ port: 0, security: sec1, logger: silentLogger, routes: [], ai });
  const appSrv = await startRouter([], {
    security: sec2,
    ai,
    log: () => {},
    status: () => ({ ok: true }),
    landingPage: () => '<html>ok</html>',
  });

  try {
    const headers1 = { 'X-DSH-Pet-Token': sec1.token, 'Content-Type': 'application/json' };
    const headers2 = { 'X-DSH-Pet-Token': sec2.token, 'Content-Type': 'application/json' };

    // 1. listener 上传合法 WAV 参考音频
    const up1 = await fetch(`http://127.0.0.1:${srv.port}/standalone-ai/tts-sample`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({ fileName: 'voice.wav', dataBase64: Buffer.from(wav).toString('base64') }),
    });
    assert.equal(up1.status, 200);
    const upData = (await up1.json()) as { ok: boolean; path: string; fileName: string; bytes: number };
    assert.equal(upData.ok, true);
    assert.equal(upData.fileName, `ref-${expectedHash}.wav`);
    assert.equal(upData.bytes, wav.byteLength);
    assert.equal(existsSync(upData.path), true);
    assert.deepEqual(new Uint8Array(readFileSync(upData.path)), wav);

    // 2. 拒绝非法格式（非 wav/mp3）
    const badExt = await fetch(`http://127.0.0.1:${srv.port}/standalone-ai/tts-sample`, {
      method: 'POST',
      headers: headers1,
      body: JSON.stringify({ fileName: 'note.txt', dataBase64: Buffer.from('hello').toString('base64') }),
    });
    assert.equal(badExt.status, 400);
    assert.equal(((await badExt.json()) as { ok: boolean }).ok, false);

    // 3. 大于 1 MiB（例如 6–10s 立体声 WAV）的合法参考音频可通过 listener 与 router 上传
    const largeWav = new Uint8Array(1200 * 1024);
    largeWav.set(makeFakeWavBytes(9), 0);
    const largeHash = createHash('sha256').update(largeWav).digest('hex').slice(0, 12);
    const largeBody = JSON.stringify({
      fileName: 'long-sample.wav',
      dataBase64: Buffer.from(largeWav).toString('base64'),
    });
    assert.ok(Buffer.byteLength(largeBody) > MAX_REQUEST_BYTES, '测试样本 JSON 应超过普通 1 MiB 请求上限');
    for (const target of [
      { port: srv.port, headers: headers1 },
      { port: appSrv.port, headers: headers2 },
    ]) {
      const upLarge = await fetch(`http://127.0.0.1:${target.port}/standalone-ai/tts-sample`, {
        method: 'POST',
        headers: target.headers,
        body: largeBody,
      });
      assert.equal(upLarge.status, 200);
      const upLargeData = (await upLarge.json()) as { ok: boolean; fileName: string; bytes: number; path: string };
      assert.equal(upLargeData.ok, true);
      assert.equal(upLargeData.fileName, `ref-${largeHash}.wav`);
      assert.equal(upLargeData.bytes, largeWav.byteLength);
      assert.equal(existsSync(upLargeData.path), true);
    }

    // 4. 超过 MAX_TTS_SAMPLE_REQUEST_BYTES（8 MiB）仍返回 413；其它路由保持 1 MiB 上限
    const overLimit = await fetch(`http://127.0.0.1:${appSrv.port}/standalone-ai/tts-sample`, {
      method: 'POST',
      headers: headers2,
      body: 'x'.repeat(MAX_TTS_SAMPLE_REQUEST_BYTES + 1),
    });
    assert.equal(overLimit.status, 413);
    await overLimit.text();

    const overLimitListener = await fetch(`http://127.0.0.1:${srv.port}/standalone-ai/tts-sample`, {
      method: 'POST',
      headers: headers1,
      body: 'x'.repeat(MAX_TTS_SAMPLE_REQUEST_BYTES + 1),
    });
    assert.equal(overLimitListener.status, 413);
    await overLimitListener.text();

    const overLimitOther = await fetch(`http://127.0.0.1:${appSrv.port}/standalone-ai/test-tts`, {
      method: 'POST',
      headers: headers2,
      body: 'x'.repeat(MAX_REQUEST_BYTES + 1),
    });
    assert.equal(overLimitOther.status, 413);
    await overLimitOther.text();

    const testRes = await fetch(`http://127.0.0.1:${appSrv.port}/standalone-ai/test-tts`, {
      method: 'POST',
      headers: headers2,
      body: JSON.stringify({
        protocol: 'mimo-chat-audio',
        baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
        model: 'mimo-v2.5-tts',
        voice: 'mimo_default',
        apiKey: 'demo-key',
      }),
    });
    assert.equal(testRes.status, 200);
    const testJson = (await testRes.json()) as { ok: boolean; audioBase64?: string; contentType?: string };
    assert.equal(testJson.ok, true);
    assert.equal(testJson.contentType, 'audio/wav');
    assert.equal(testJson.audioBase64, Buffer.from(outAudio).toString('base64'));
  } finally {
    ai.dispose();
    await srv.close();
    await appSrv.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('MiMo 音色克隆自动切换模型、缺样拦截、指纹隔离与错误提示', async () => {
  assert.equal(resolveMimoEffectiveModel('', true), 'mimo-v2.5-tts-voiceclone');
  assert.equal(resolveMimoEffectiveModel('mimo-v2.5-tts', true), 'mimo-v2.5-tts-voiceclone');
  assert.equal(resolveMimoEffectiveModel('mimo-v2-tts', true), 'mimo-v2-tts-voiceclone');
  assert.equal(resolveMimoEffectiveModel('mimo-v2.5-tts-voiceclone', true), 'mimo-v2.5-tts-voiceclone');
  assert.equal(resolveMimoEffectiveModel('custom-tts-model', true), 'custom-tts-model');
  assert.equal(resolveMimoEffectiveModel('mimo-v2.5-tts', false), 'mimo-v2.5-tts');

  const dir = mkdtempSync(join(tmpdir(), 'mifan-tts-auto-model-'));
  const wavFile = join(dir, 'sample.wav');
  const wavBytes = makeFakeWavBytes(15);
  writeFileSync(wavFile, wavBytes);

  const outAudio = makeFakeWavBytes(16);
  const stub = stubFetch(
    () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { audio: { data: Buffer.from(outAudio).toString('base64') } } }],
        }),
        { status: 200 },
      ),
  );

  try {
    const baseCfg: CustomTtsConfig = {
      enabled: true,
      protocol: 'mimo-chat-audio',
      baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
      model: 'mimo-v2.5-tts',
      voice: '__clone__',
      stylePrompt: '软萌说话',
      referenceAudioPath: wavFile,
      format: 'wav',
      apiKey: 'test-key',
    };

    // 1. model 为 mimo-v2.5-tts 且 voice 为 __clone__ 时，自动升为 mimo-v2.5-tts-voiceclone
    const autoRes = await testCustomTtsSynthesis(baseCfg, '自动切换测试', stub.fn);
    assert.equal(autoRes.ok, true);
    assert.match(autoRes.message, /mimo-v2\.5-tts-voiceclone/);
    assert.equal(JSON.parse(String(stub.calls[0]?.init.body)).model, 'mimo-v2.5-tts-voiceclone');

    // 2. 显式使用 voiceclone 模型时，即便 voice 仍为预设名也走克隆 Data-URI
    const modelRes = await testCustomTtsSynthesis(
      { ...baseCfg, model: 'mimo-v2.5-tts-voiceclone', voice: 'mimo_default' },
      '显式克隆模型测试',
      stub.fn,
    );
    assert.equal(modelRes.ok, true);
    const secondBody = JSON.parse(String(stub.calls[1]?.init.body));
    assert.equal(secondBody.model, 'mimo-v2.5-tts-voiceclone');
    assert.equal(secondBody.audio.voice, `data:audio/wav;base64,${Buffer.from(wavBytes).toString('base64')}`);

    // 3. 缺参考音频时在请求前直接拦截（不调用 fetch）
    const callsBefore = stub.calls.length;
    const noRefVoice = await testCustomTtsSynthesis({ ...baseCfg, referenceAudioPath: '' }, '缺音频', stub.fn);
    const noRefModel = await testCustomTtsSynthesis(
      { ...baseCfg, model: 'mimo-v2.5-tts-voiceclone', voice: 'mimo_default', referenceAudioPath: '' },
      '缺音频',
      stub.fn,
    );
    assert.equal(noRefVoice.ok, false);
    assert.equal(noRefModel.ok, false);
    assert.equal(stub.calls.length, callsBefore);

    // 4. 预设与克隆指纹严格隔离
    const fpPreset = computeCustomTtsFingerprint({ ...baseCfg, voice: 'mimo_default' });
    const fpClone = computeCustomTtsFingerprint(baseCfg);
    assert.notEqual(fpPreset, fpClone);

    // 5. 上游若仍报 400 Unknown voice: data:audio/... 返回明确中文提示
    const errStub = stubFetch(
      () =>
        new Response(
          JSON.stringify({
            error: { code: '400', message: 'Param Incorrect', param: 'Unknown voice: data:audio/wav;base64,abc' },
          }),
          { status: 400 },
        ),
    );
    try {
      const errRes = await testCustomTtsSynthesis(baseCfg, '异常提示测试', errStub.fn);
      assert.equal(errRes.ok, false);
      assert.match(errRes.message, /当前模型不支持音色克隆.*mimo-v2\.5-tts-voiceclone/);
    } finally {
      errStub.restore();
    }

    // 6. 设置页前端脚本语法合法且包含音色-模型联动函数
    const clientCode = aiScript();
    assert.doesNotThrow(() => new Function(clientCode));
    assert.match(clientCode, /syncTtsModelForVoice/);
  } finally {
    stub.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});
