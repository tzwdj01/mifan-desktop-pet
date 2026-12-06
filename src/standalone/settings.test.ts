import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { POWERCONTEXT_MEMORY_ID } from '../shared/memory.ts';
import { validateSettings, publicSettings } from './settings.ts';
import { settingsPage, settingsScript, settingsStyle } from './settings-page.ts';
import { bootScript } from './settings-page/script/boot.ts';
import { coreScript } from './settings-page/script/core.ts';
import { globalsScript } from './settings-page/script/globals.ts';
import { overlayScript } from './settings-page/script/overlay.ts';
import { petsScript } from './settings-page/script/pets.ts';
import { widgetsScript } from './settings-page/script/widgets.ts';

/** 记录到的一条请求。 */
type RecordedRequest = {
  url: string;
  options: { method: string; body?: string; headers: Record<string, string> };
};

/** getElementById 的替身：只实现页面脚本用到的那几个属性。 */
type FakeElement = {
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  textContent: string;
  dataset: Record<string, string>;
  files?: unknown[];
  children: unknown[];
  listeners: Record<string, (event?: unknown) => Promise<void> | void>;
  addEventListener: (name: string, fn: (event?: unknown) => Promise<void> | void) => void;
  append: (...kids: unknown[]) => void;
  setAttribute: () => void;
  reportValidity: () => boolean;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
};

/** createElement 的替身：能追加、能设属性、能点、能被读值。 */
type FakeNode = {
  nodeType: number;
  isConnected: boolean;
  hidden: boolean;
  value: string;
  checked: boolean;
  disabled: boolean;
  textContent: string;
  className: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, () => void>;
  classList: { toggle(): void };
  append(...kids: unknown[]): void;
  setAttribute(): void;
  addEventListener(name: string, fn: () => void): void;
  removeEventListener(): void;
  remove(): void;
  focus(): void;
  scrollIntoView(): void;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
  readonly firstElementChild: FakeNode | null;
};

/** 一次页面启动后的句柄：各 test 自己起一份，互不共享状态。 */
interface Page {
  /** 按 id 取到启动时被脚本访问过的元素。 */
  element(id: string): FakeElement;
  /** 脚本发出的全部请求，按发出顺序。 */
  requests: RecordedRequest[];
  /** createElement 造出来的节点都会挂到 body 上（菜单、弹窗）。 */
  body: FakeNode;
  /** 地址片段是否已被清掉，清成什么。 */
  stripped(): string;
  /** 打到 AI 设置端点的请求。 */
  aiRequests(): RecordedRequest[];
  /** 最后一次 AI 设置请求的请求体。 */
  lastAiBody(): Record<string, unknown>;
  /** 最近一次确认框的两个按钮；没弹过就是空数组。 */
  lastDialogActions(): FakeNode[];
}

/**
 * 起一份页面：假 DOM + 真脚本。
 *
 * 每个 test 都新建，避免用例之间互相污染——脚本在启动时会发请求、改元素状态。
 */
async function setupPage(): Promise<Page> {
  const elements = new Map<string, FakeElement>();
  const element = (id: string): FakeElement => {
    if (!elements.has(id))
      elements.set(id, {
        value: '',
        checked: false,
        disabled: false,
        hidden: false,
        textContent: '',
        dataset: {},
        children: [],
        listeners: {},
        addEventListener(name, fn) {
          this.listeners[name] = fn;
        },
        append(...kids) {
          this.children.push(...kids);
        },
        setAttribute() {},
        reportValidity: () => true,
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 36, width: 200, height: 36 }),
      });
    return elements.get(id)!;
  };
  const node = (): FakeNode => {
    const el: Record<string, unknown> = {
      nodeType: 1,
      isConnected: true,
      hidden: false,
      value: '',
      checked: false,
      disabled: false,
      textContent: '',
      className: '',
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      children: [] as unknown[],
      listeners: {} as Record<string, () => void>,
      classList: { toggle() {} },
      append(...kids: unknown[]) {
        (el.children as unknown[]).push(...kids);
      },
      setAttribute() {},
      addEventListener(name: string, fn: () => void) {
        (el.listeners as Record<string, () => void>)[name] = fn;
      },
      removeEventListener() {},
      remove() {
        el.isConnected = false;
      },
      focus() {},
      scrollIntoView() {},
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 36, width: 200, height: 36 }),
      get firstElementChild() {
        return (el.children as Array<{ nodeType?: number }>).find((kid) => kid && kid.nodeType === 1) ?? null;
      },
    };
    return el as unknown as FakeNode;
  };

  const body = node();
  const requests: RecordedRequest[] = [];
  let stripped = '';
  runInNewContext(settingsScript, {
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    FileReader: class {
      result = '';
      onload: (() => void) | null = null;
      readAsDataURL(file: { base64?: string }) {
        this.result = 'data:audio/wav;base64,' + (file.base64 ?? 'UklGRg==');
        queueMicrotask(() => this.onload?.());
      }
    },
    window: { addEventListener() {}, removeEventListener() {}, innerHeight: 800, confirm: () => false },
    document: {
      getElementById: element,
      createElement: node,
      createElementNS: node,
      createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      body,
    },
    location: { hash: '#token=process-capability', pathname: '/standalone-ai/' },
    history: {
      replaceState: (_a: unknown, _b: unknown, path: string) => {
        stripped = path;
      },
    },
    fetch: async (url: string, options: RecordedRequest['options']) => {
      requests.push({ url, options });
      if (url === '/standalone-ai/models') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            models: [
              { id: 'm-one', name: 'M One' },
              { id: 'm-two', name: 'm-two' },
            ],
          }),
        };
      }
      if (url === '/standalone-ai/balance') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            provider: 'deepseek-official',
            shape: 'money',
            data: { wallets: [{ currency: 'CNY', total: '12.34', granted: '0.00', toppedUp: '12.34' }] },
          }),
        };
      }
      if (url === '/standalone-ai/test-asr') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            status: 200,
            endpoint: 'https://asr.example.test/v1/audio/transcriptions',
            message: '连接成功（https://asr.example.test/v1/audio/transcriptions · whisper-1）',
          }),
        };
      }
      if (url === '/standalone-ai/test-tts') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            message: '合成成功（mimo-v2.5-tts · mimo_default）',
            audioBase64: 'UklGRg==',
            contentType: 'audio/wav',
          }),
        };
      }
      if (url === '/standalone-ai/tts-sample') {
        const body = options.body ? (JSON.parse(options.body) as { fileName?: string }) : {};
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            path: '/tmp/dsh-pet/tts-samples/ref-sample.wav',
            fileName: body.fileName ?? 'ref.wav',
            bytes: 4096,
          }),
        };
      }
      const parsedBody = url === '/standalone-ai/settings' && options.body ? JSON.parse(options.body) : {};
      const clearing = parsedBody.clearKey === true;
      const clearingAsr = parsedBody.clearAsrKey === true;
      const clearingTtsKey = parsedBody.clearTtsKey === true;
      const clearingTtsSample = parsedBody.clearTtsSample === true;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          service: 'deepseek-official',
          protocol: 'anthropic',
          baseUrl: 'https://example.test',
          model: 'x',
          profiles: {
            custom: { protocol: 'openai-compatible', baseUrl: 'https://mine.test', model: 'my-model' },
            'deepseek-official': { protocol: 'anthropic', baseUrl: 'https://example.test', model: 'x' },
            'opencode-go': { protocol: 'openai-compatible', baseUrl: 'https://opencode.test/v1', model: 'go-model' },
            commandcode: { protocol: 'openai-compatible', baseUrl: 'https://cc.test/v1', model: '' },
          },
          services: [
            { id: 'custom', label: '自定义', keyName: 'CUSTOM_API_KEY', protocol: 'openai-compatible' },
            {
              id: 'deepseek-official',
              label: 'DeepSeek 官方',
              keyName: 'DEEPSEEK_API_KEY',
              protocol: 'openai-compatible',
            },
            { id: 'opencode-go', label: 'opencode Go', keyName: 'OPENCODE_GO_API_KEY', protocol: 'openai-compatible' },
            { id: 'commandcode', label: 'commandcode', keyName: 'COMMANDCODE_API_KEY', protocol: 'openai-compatible' },
          ],
          savedKeys: clearing ? [] : ['DEEPSEEK_API_KEY'],
          hasKey: !clearing,
          webSearch: true,
          asr: {
            enabled: true,
            protocol: 'transcriptions',
            useChatConfig: true,
            baseUrl: 'https://asr.example.test/v1',
            model: 'whisper-1',
            hasKey: !clearingAsr,
          },
          asrPresets: [
            {
              id: 'custom',
              label: '自定义',
              protocol: 'transcriptions',
              baseUrl: '',
              model: '',
              note: '自定义地址',
            },
            {
              id: 'chat-audio-demo',
              label: 'Chat Audio 示例',
              protocol: 'chat-audio',
              baseUrl: 'https://asr-chat.example.test/v1',
              model: 'demo-asr',
              note: '走 chat-audio',
            },
          ],
          tts: {
            enabled: true,
            protocol: 'mimo-chat-audio',
            useAsrConfig: true,
            baseUrl: 'https://tts.example.test/v1',
            model: 'mimo-v2.5-tts',
            voice: 'mimo_default',
            stylePrompt: '轻快自然地说话',
            referenceAudioPath: clearingTtsSample ? '' : '/tmp/dsh-pet/tts-samples/saved.wav',
            format: 'wav',
            hasKey: !clearingTtsKey,
          },
          ttsPresets: [
            {
              id: 'xiaomi-mimo',
              label: '小米 MiMo（Chat Audio）',
              protocol: 'mimo-chat-audio',
              baseUrl: 'https://tts.example.test/v1',
              model: 'mimo-v2.5-tts',
              voice: 'mimo_default',
              note: '小米 MiMo 预设',
            },
            {
              id: 'openai-speech',
              label: '自定义（OpenAI /v1/audio/speech）',
              protocol: 'openai-speech',
              baseUrl: '',
              model: 'tts-1',
              voice: 'alloy',
              note: 'OpenAI 兼容接口',
            },
          ],
          mimoVoices: ['mimo_default', '冰糖', '茉莉'],
          automaticWhispers: false,
          whisperIntervalSec: 300,
          maxTokens: 1024,
        }),
      };
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  const aiRequests = () => requests.filter(({ url }) => url === '/standalone-ai/settings');
  return {
    element,
    requests,
    body,
    stripped: () => stripped,
    aiRequests,
    lastAiBody: () => {
      const list = aiRequests();
      return JSON.parse(list[list.length - 1].options.body ?? '{}');
    },
    lastDialogActions: () => {
      const masks = body.children.filter((kid) => kid.className === 'dialogMask');
      const panel = masks[masks.length - 1]?.children[0];
      return panel ? panel.children[2].children : [];
    },
  };
}

/** 等两轮事件循环，让脚本里的 await 链落定。 */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test('settings validation accepts per-service keys and profiles, rejects unknown fields', () => {
  const input = {
    service: 'custom',
    keys: { CUSTOM_API_KEY: '' },
    profiles: {
      custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test/v1', model: 'model' },
    },
    automaticWhispers: false,
    whisperIntervalSec: 300,
    maxTokens: 512,
  };
  assert.deepEqual(validateSettings(input), input);
  assert.deepEqual(validateSettings({ clearKey: true }), { clearKey: true });
  for (const input of [
    null,
    [],
    { protocol: 'other' },
    { clearKey: 'yes' },
    { whisperIntervalSec: 59 },
    { whisperIntervalSec: 1.5 },
    { maxTokens: 99999 },
    { apiKey: 123 },
    { hasKey: true },
    { enabled: true },
    { baseUrl: 'file:///a' },
    {
      profiles: {
        custom: { protocol: 'openai-compatible', baseUrl: 'https://user:secret@example.test/v1', model: '' },
      },
    },
    { profiles: { custom: { protocol: 'openai-compatible', baseUrl: 'https://example.test/?key=secret', model: '' } } },
  ]) {
    assert.throws(() => validateSettings(input), Error, JSON.stringify(input));
  }
});

test('public settings are an allowlist even if backend accidentally includes credentials', () => {
  const actual = publicSettings({
    protocol: 'anthropic',
    service: 'deepseek-official',
    profiles: { custom: { protocol: 'anthropic', baseUrl: '', model: '' } },
    services: [{ id: 'custom', label: '自定义' }],
    apiKey: 'never expose',
    token: 'never expose',
    hasKey: true,
    model: 'x',
    enabled: false,
  });
  assert.deepEqual(actual, {
    protocol: 'anthropic',
    service: 'deepseek-official',
    profiles: { custom: { protocol: 'anthropic', baseUrl: '', model: '' } },
    services: [{ id: 'custom', label: '自定义' }],
    hasKey: true,
    model: 'x',
  });
  assert.equal(JSON.stringify(actual).includes('never expose'), false);
});

test('settings shell is accessible, self contained, and never saves browser secrets', () => {
  assert.match(settingsPage, /lang="zh-CN"/);
  assert.match(settingsPage, /type="password"/);
  assert.match(settingsPage, /aria-live="polite"/);
  assert.match(settingsPage, /data-tab="config"/);
  assert.match(settingsPage, /data-tab="chat"/);
  assert.match(settingsPage, /id="panel-config"/);
  assert.match(settingsScript, /history\.replaceState/);
  assert.match(settingsScript, /X-DSH-Pet-Token/);
  assert.doesNotMatch(settingsScript, /localStorage|sessionStorage|document\.cookie|innerHTML/);
  assert.doesNotMatch(settingsPage, /https?:\/\/(?!example)/);
  assert.match(settingsStyle, /focus-visible/);
});

test('启动：地址片段被清掉，密钥框清空并显示已保存', async () => {
  const page = await setupPage();
  assert.equal(page.stripped(), '/standalone-ai/');
  assert.equal(page.element('apiKey').value, '');
  assert.equal(page.element('key-state').textContent, '已保存 · 不回显');
  assert.ok(
    page.aiRequests().every(({ options }) => options.headers['X-DSH-Pet-Token'] === 'process-capability'),
    'AI 请求必须带本次运行的访问令牌',
  );
});

test('保存：密钥只写不回显，按当前服务商提交 keys 与 profile', async () => {
  const page = await setupPage();
  page.element('apiKey').value = 'write-only-fake-key';
  await page.element('settings').listeners.submit({ preventDefault() {} });
  const body = page.lastAiBody() as unknown as {
    service: string;
    keys: Record<string, string>;
    profiles: Record<string, { protocol: string; baseUrl: string; model: string }>;
  };
  assert.equal(page.element('apiKey').value, '');
  assert.equal(body.service, 'deepseek-official');
  assert.deepEqual(body.keys, { DEEPSEEK_API_KEY: 'write-only-fake-key' });
  assert.deepEqual(body.profiles, {
    'deepseek-official': { protocol: 'anthropic', baseUrl: 'https://example.test', model: 'x' },
  });
  assert.equal('enabled' in body, false, '页面不再提交启用位');
});

test('查询余额：选了服务商才可点，结果拼成一行金额并带上访问令牌', async () => {
  const page = await setupPage();
  await settle();
  const button = page.element('balance-btn');
  const result = page.element('balance-result');
  assert.equal(button.disabled, false, '已保存 deepseek-official，按钮应可点');

  const balanceRequests = () => page.requests.filter(({ url }) => url === '/standalone-ai/balance');
  await button.listeners.click();
  await settle();

  assert.equal(balanceRequests().length, 1);
  assert.equal(balanceRequests()[0].options.headers['X-DSH-Pet-Token'], 'process-capability');
  assert.match(result.textContent, /CNY 12\.34/);
  assert.equal(result.dataset.ok, 'true');
  assert.equal(button.disabled, false, '查询结束后按钮恢复可点');
});

test('删除密钥：先弹确认框，取消不发请求，确认才提交 clearKey 与当前服务商', async () => {
  const page = await setupPage();
  page.element('key-delete').listeners.click();
  await settle();
  assert.equal(page.lastDialogActions().length, 2, '删除前必须先弹确认框');

  const before = page.aiRequests().length;
  page.lastDialogActions()[0].listeners.click();
  await settle();
  assert.equal(page.aiRequests().length, before, '取消后不得发出删除请求');

  page.element('key-delete').listeners.click();
  await settle();
  page.lastDialogActions()[1].listeners.click();
  await settle();
  assert.equal(page.lastAiBody().clearKey, true);
  assert.equal(page.lastAiBody().service, 'deepseek-official', '删的必须是用户当前看到的这家');
  assert.equal(page.element('key-state').textContent, '尚未设置');
  assert.equal(page.element('key-actions').hidden, true, '没有密钥时不再显示删除入口');
});

test('拉取模型：用表单草稿请求端点，选中后写回输入框并标记未保存', async () => {
  const page = await setupPage();
  page.element('baseUrl').value = 'https://draft.test/v1';
  page.element('apiKey').value = 'draft-key';
  page.element('model-toggle').listeners.click();
  await settle();

  const modelRequests = () => page.requests.filter(({ url }) => url === '/standalone-ai/models');
  assert.equal(modelRequests().length, 1);
  assert.deepEqual(JSON.parse(modelRequests()[0].options.body ?? '{}'), {
    protocol: 'anthropic',
    baseUrl: 'https://draft.test/v1',
    apiKey: 'draft-key',
  });
  assert.equal(modelRequests()[0].options.headers['X-DSH-Pet-Token'], 'process-capability');
  assert.match(page.element('model-result').textContent, /已拉取 2 个模型/);
  assert.equal(page.element('model').value, 'x', '拉取本身不得改动已填的模型');

  const menus = page.body.children.filter((kid) => kid.className === 'selectMenu');
  const menu = menus[menus.length - 1];
  assert.ok(menu, '拉到模型后必须直接弹出候选菜单');
  assert.equal(menu.children[0].className, 'selectSearchRow', '模型菜单必须先给一个搜索框');
  menu.children[1].listeners.click();
  assert.equal(page.element('model').value, 'm-one');
  assert.equal(page.element('dirty').hidden, false);
});

test('模型搜索：输入即过滤，大小写无关，清空恢复全部', async () => {
  const page = await setupPage();
  page.element('baseUrl').value = 'https://draft.test/v1';
  page.element('apiKey').value = 'draft-key';
  page.element('model-toggle').listeners.click();
  await settle();

  const menu = page.body.children.filter((kid) => kid.className === 'selectMenu').pop() as FakeNode;
  const search = menu.children[0].children[0];
  const first = menu.children[1];
  const second = menu.children[2];

  search.value = 'ONE';
  search.listeners.input();
  assert.equal(first.hidden, false, '「ONE」应该命中 M One');
  assert.equal(second.hidden, true, 'm-two 不该留在结果里');

  search.value = '';
  search.listeners.input();
  assert.equal(first.hidden, false);
  assert.equal(second.hidden, false);
});

test('OpenAI 兼容 ASR 配置校验：支持保存、clearAsrKey 并拒绝不安全地址', () => {
  const valid = validateSettings({
    asr: {
      enabled: true,
      useChatConfig: false,
      baseUrl: 'https://asr.example.test/v1',
      model: 'whisper-large-v3',
      apiKey: 'secret',
    },
  });
  assert.equal(valid.asr?.enabled, true);
  assert.equal(validateSettings({ clearAsrKey: true }).clearAsrKey, true);
  assert.throws(() => validateSettings({ asr: { baseUrl: 'https://user:pass@asr.example.test/v1' } }));
  assert.equal(
    'asr' in
      publicSettings({ asr: { enabled: true, useChatConfig: true, baseUrl: '', model: 'whisper-1', hasKey: false } }),
    true,
  );
});

test('自定义语音合成（TTS / MiMo）配置校验：支持保存、clearTtsKey/clearTtsSample、白名单放行并拒绝不安全地址', () => {
  const valid = validateSettings({
    tts: {
      enabled: true,
      protocol: 'mimo-chat-audio',
      useAsrConfig: false,
      baseUrl: 'https://tts.example.test/v1',
      model: 'mimo-v2.5-tts',
      voice: 'mimo_default',
      stylePrompt: '软萌温柔',
      referenceAudioPath: '/tmp/dsh-pet/tts-samples/ref-abc123.wav',
      format: 'wav',
      apiKey: 'tts-secret',
    },
  });
  assert.equal(valid.tts?.enabled, true);
  assert.equal(valid.tts?.protocol, 'mimo-chat-audio');
  assert.equal(valid.tts?.format, 'wav');
  assert.equal(validateSettings({ clearTtsKey: true }).clearTtsKey, true);
  assert.equal(validateSettings({ clearTtsSample: true }).clearTtsSample, true);

  assert.throws(() => validateSettings({ tts: { baseUrl: 'https://user:pass@tts.example.test/v1' } }));
  assert.throws(() => validateSettings({ tts: { baseUrl: 'https://tts.example.test/v1?token=1' } }));
  assert.throws(() => validateSettings({ tts: { baseUrl: 'file:///etc/passwd' } }));
  assert.throws(() => validateSettings({ tts: { protocol: 'unknown-proto' } }));
  assert.throws(() => validateSettings({ tts: { format: 'ogg' } }));
  assert.throws(() => validateSettings({ tts: { unknownField: true } }));

  const pub = publicSettings({
    tts: { enabled: true, protocol: 'mimo-chat-audio', hasKey: true },
    ttsPresets: [{ id: 'mimo-tts', label: 'MiMo' }],
    mimoVoices: ['mimo_default', '冰糖'],
    apiKey: 'leaked-secret',
    keys: { CUSTOM_API_KEY: 'leaked' },
  });
  assert.equal('tts' in pub, true);
  assert.equal('ttsPresets' in pub, true);
  assert.equal('mimoVoices' in pub, true);
  assert.equal('apiKey' in pub, false);
  assert.equal('keys' in pub, false);
});

test('OpenAI 兼容 ASR UI：支持填入对话地址、测试连接、保存与确认清空 ASR 密钥', async () => {
  const page = await setupPage();
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();

  assert.equal(page.element('asr-enabled').checked, true);
  assert.equal(page.element('asr-base-url').value, 'https://asr.example.test/v1');
  assert.equal(page.element('asr-key-state').textContent, '已保存 · 不回显');

  page.element('baseUrl').value = 'https://chat.example.test/v1';
  page.element('asr-fill-chat').listeners.click();
  assert.equal(page.element('asr-base-url').value, 'https://chat.example.test/v1');

  page.element('asr-model').value = 'whisper-large-v3';
  page.element('asr-api-key').value = 'new-asr-key';
  page.element('asr-test-btn').listeners.click();
  await settle();
  const asrTests = page.requests.filter(({ url }) => url === '/standalone-ai/test-asr');
  assert.equal(asrTests.length, 1);
  assert.equal(asrTests[0].options.headers['X-DSH-Pet-Token'], 'process-capability');
  assert.match(page.element('asr-test-result').textContent, /连接成功/);

  await page.element('settings').listeners.submit({ preventDefault() {} });
  await settle();
  const savedAsr = page.lastAiBody().asr as Record<string, unknown>;
  assert.deepEqual(savedAsr, {
    enabled: true,
    protocol: 'transcriptions',
    useChatConfig: true,
    baseUrl: 'https://chat.example.test/v1',
    model: 'whisper-large-v3',
    apiKey: 'new-asr-key',
  });
  assert.equal(page.element('asr-api-key').value, '');

  page.element('asr-key-delete').listeners.click();
  await settle();
  page.lastDialogActions()[1].listeners.click();
  await settle();
  assert.equal(page.lastAiBody().clearAsrKey, true);
  assert.equal(page.element('asr-key-state').textContent, '尚未设置');
  assert.equal(page.element('asr-key-actions').hidden, true);
});

test('DeepSeek 联网搜索配置校验、白名单放行与 UI 开关交互', async () => {
  assert.equal(validateSettings({ webSearch: false }).webSearch, false);
  assert.equal(publicSettings({ webSearch: true, apiKey: 'secret' }).webSearch, true);
  assert.equal('apiKey' in publicSettings({ webSearch: true, apiKey: 'secret' }), false);

  const page = await setupPage();
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();

  assert.equal(page.element('web-search').checked, true);
  assert.match(page.element('web-search-note').textContent, /DeepSeek 官方/);

  // 切换服务商到「自定义」时，说明提示随之切为当前服务商暂不生效
  const serviceRoot = page.element('service-host').children[0] as FakeNode;
  serviceRoot.children[0].listeners.click();
  const serviceMenu = page.body.children.filter((kid) => kid.className === 'selectMenu').pop() as FakeNode;
  serviceMenu.children[0].listeners.click();
  assert.match(page.element('web-search-note').textContent, /暂不生效/);

  // 取消勾选后触发 change 标脏，保存提交 webSearch: false
  page.element('web-search').checked = false;
  await page.element('web-search').listeners.change();
  assert.equal(page.element('dirty').hidden, false);
  await page.element('settings').listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(page.lastAiBody().webSearch, false);
});

test('独立设置页保留米饭品牌、中性视觉主题、热更新控件与全部 7 种中文预设字体名且无 Dokie 残留', () => {
  assert.ok(settingsPage.includes('米饭桌宠'));
  assert.ok(settingsScript.includes('米饭'));
  assert.ok(settingsScript.includes('新猫咪'));
  assert.ok(settingsScript.includes('喵～'));
  assert.equal(/dokie|朵朵琪/i.test(settingsPage), false);
  assert.equal(/dokie|朵朵琪/i.test(settingsScript), false);
  assert.equal(/dokie|朵朵琪/i.test(settingsStyle), false);

  for (const label of ['软糖体（内置）', '微软雅黑 / 苹方', '幼圆', '楷体', '宋体', '漫画体', '系统默认']) {
    assert.ok(settingsScript.includes(label), `settingsScript missing Chinese font label: ${label}`);
  }

  // 保留米饭浅色中性主题（禁止混入抹茶绿 / 暖黄配色），同时具备二级导航样式
  assert.ok(settingsStyle.includes('--dsw-static-blue-500:#3b82f6'));
  assert.ok(settingsStyle.includes('--dsw-static-neutral-bluish-50:#f9fafb'));
  assert.equal(settingsStyle.includes('#5E7A26'), false);
  assert.equal(settingsStyle.includes('#FAF7F0'), false);
  for (const cssClass of ['.navGroup', '.navGroupHead', '.navSubList', '.navSubCell', '.navGroupChevron']) {
    assert.ok(settingsStyle.includes(cssClass), `settingsStyle missing 2-level nav class: ${cssClass}`);
  }

  // 保留米饭热更新与加速镜像控件
  for (const hotId of ['g-update-mirror-enabled', 'g-update-mirror-url', 'g-hot-update-btn', 'g-hot-restart-btn']) {
    assert.ok(settingsScript.includes(hotId), `settingsScript missing Mifan hot-update control: ${hotId}`);
  }
});

test('设置页侧边栏包含可折叠二级分区、独立碎碎念开关、语音快捷键与 Antigravity 联动控件', () => {
  for (const snippet of [
    'class="navGroupHead"',
    'id="nav-sub-pet"',
    'id="nav-sub-ai"',
    'data-section="pet-basic"',
    'data-section="pet-motion"',
    'data-section="pet-voice"',
    'data-section="pet-brain"',
    'data-section="pet-system"',
    'data-section="ai-chat"',
    'data-section="ai-asr"',
    'data-section="ai-tts"',
    'id="card-ai-chat"',
    'id="card-ai-asr"',
    'id="card-ai-tts"',
    'id="pet-footer"',
    'id="ai-footer"',
  ]) {
    assert.ok(settingsPage.includes(snippet), `settingsPage missing sidebar/section snippet: ${snippet}`);
  }
  for (const token of [
    'applyConfigSection',
    'g-voice-manual-whisper',
    'g-voice-hotkey-enabled',
    'g-voice-hotkey',
    'g-voice-hotkey-mode',
    'g-voice-silence-ms',
    'g-voice-auto-send',
    'g-antigravity-watch',
    'g-agy-watch-state',
    'antigravity-watcher',
    'AI_TEST_TTS_URL',
    'AI_TTS_SAMPLE_URL',
  ]) {
    assert.ok(settingsScript.includes(token), `settingsScript missing expected symbol/id: ${token}`);
  }
});

test('二级折叠侧边栏：分组折叠展开、切换桌宠与 AI 分区过滤卡片并更新标题', () => {
  type NavNode = {
    id: string;
    hidden: boolean;
    scrollTop: number;
    textContent: string;
    dataset: Record<string, string>;
    attrs: Record<string, string>;
    parentNode: NavNode | null;
    listeners: Record<string, (ev?: unknown) => void>;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
    addEventListener(name: string, fn: (ev?: unknown) => void): void;
    focus(): void;
  };
  const makeNav = (
    id: string,
    dataset: Record<string, string> = {},
    attrs: Record<string, string> = {},
    parentNode: NavNode | null = null,
  ): NavNode => ({
    id,
    hidden: false,
    scrollTop: 99,
    textContent: '',
    dataset,
    attrs: { ...attrs },
    parentNode,
    listeners: {},
    getAttribute(name) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
    addEventListener(name, fn) {
      this.listeners[name] = fn;
    },
    focus() {},
  });

  const subPet = makeNav('nav-sub-pet');
  const subAi = makeNav('nav-sub-ai');
  const headPet = makeNav('head-pet', { target: 'nav-sub-pet' }, { 'aria-expanded': 'true' });
  const headAi = makeNav('head-ai', { target: 'nav-sub-ai' }, { 'aria-expanded': 'true' });
  const cellChat = makeNav('tab-chat', { tab: 'chat', title: '对话' });
  const cellPetBasic = makeNav(
    'tab-config',
    { tab: 'config', section: 'pet-basic', title: '桌宠设置 · 宠物与外观' },
    {},
    subPet,
  );
  const cellPetVoice = makeNav(
    'tab-config-voice',
    { tab: 'config', section: 'pet-voice', title: '桌宠设置 · 语音与快捷键' },
    {},
    subPet,
  );
  const cellAiTts = makeNav(
    'tab-ai-tts',
    { tab: 'config', section: 'ai-tts', title: 'AI 服务商 · 语音合成（TTS）' },
    {},
    subAi,
  );

  const petCardBasic = makeNav('pet-basic-card', { petSection: 'pet-basic' });
  const petCardVoice = makeNav('pet-voice-card', { petSection: 'pet-voice' });
  const aiCardChat = makeNav('card-ai-chat', { aiSection: 'ai-chat' });
  const aiCardTts = makeNav('card-ai-tts', { aiSection: 'ai-tts' });

  const byIdMap = new Map<string, NavNode>([
    ['nav-sub-pet', subPet],
    ['nav-sub-ai', subAi],
    ['panel-chat', makeNav('panel-chat')],
    ['panel-config', makeNav('panel-config')],
    ['page-title', makeNav('page-title')],
    ['pet-cards', makeNav('pet-cards')],
    ['pet-footer', makeNav('pet-footer')],
    ['settings', makeNav('settings')],
    ['config-scroll', makeNav('config-scroll')],
  ]);

  const queryMap: Record<string, NavNode[]> = {
    '.navGroupHead': [headPet, headAi],
    '.navCell': [cellChat, cellPetBasic, cellPetVoice, cellAiTts],
    '[data-tab]': [cellChat, cellPetBasic, cellPetVoice, cellAiTts],
    '[data-pet-section]': [petCardBasic, petCardVoice],
    '[data-ai-section]': [aiCardChat, aiCardTts],
  };

  const script = [
    coreScript('/dsh-pet-7340', {
      voices: [],
      defaultVoice: 'edge/zh-CN-XiaoyiNeural',
      fonts: ['candy'],
      displays: ['desktop'],
      corners: ['bottom-right'],
      physics: {},
      font: {},
      weights: { idle: 10, turn: 5, move: 5 },
      powerContextProviderId: POWERCONTEXT_MEMORY_ID,
    }),
    bootScript(),
    'wireTabs(); globalThis.__nav = { state, selectTab, applyConfigSection };',
  ].join('\n');

  const ctx: Record<string, unknown> = {
    URLSearchParams,
    location: { hash: '', pathname: '/standalone-ai/' },
    history: { replaceState() {} },
    document: {
      getElementById: (id: string) => byIdMap.get(id) ?? null,
      querySelectorAll: (sel: string) => queryMap[sel] ?? [],
    },
  };
  runInNewContext(script, ctx);

  // 折叠与展开分组
  headPet.listeners.click();
  assert.equal(headPet.getAttribute('aria-expanded'), 'false');
  assert.equal(subPet.hidden, true);

  // 点击子分区会自动重新展开所属分组并仅展示目标分区卡片
  cellPetVoice.listeners.click();
  assert.equal(headPet.getAttribute('aria-expanded'), 'true');
  assert.equal(subPet.hidden, false);
  assert.equal(byIdMap.get('panel-config')!.hidden, false);
  assert.equal(byIdMap.get('panel-chat')!.hidden, true);
  assert.equal(byIdMap.get('pet-cards')!.hidden, false);
  assert.equal(byIdMap.get('pet-footer')!.hidden, false);
  assert.equal(byIdMap.get('settings')!.hidden, true);
  assert.equal(petCardBasic.hidden, true);
  assert.equal(petCardVoice.hidden, false);
  assert.equal(aiCardTts.hidden, true);
  assert.equal(byIdMap.get('page-title')!.textContent, '桌宠设置 · 语音与快捷键');
  assert.equal(byIdMap.get('config-scroll')!.scrollTop, 0);

  // 切换到 AI TTS 分区：隐藏桌宠卡片与保存栏，只展示 TTS 卡片
  cellAiTts.listeners.click();
  assert.equal(byIdMap.get('pet-cards')!.hidden, true);
  assert.equal(byIdMap.get('pet-footer')!.hidden, true);
  assert.equal(byIdMap.get('settings')!.hidden, false);
  assert.equal(aiCardChat.hidden, true);
  assert.equal(aiCardTts.hidden, false);
  assert.equal(byIdMap.get('page-title')!.textContent, 'AI 服务商 · 语音合成（TTS）');
});

test('桌宠全局草稿与卡片：独立手动碎碎念、语音快捷键/VAD、Antigravity 联动与遥测渲染', async () => {
  type ProbeNode = {
    nodeType: number;
    id?: string;
    attrs: Record<string, string>;
    dataset: Record<string, string>;
    children: ProbeNode[];
    listeners: Record<string, (ev?: unknown) => Promise<void> | void>;
    value: string;
    checked: boolean;
    disabled: boolean;
    hidden: boolean;
    textContent: string;
    blurred?: boolean;
    setAttribute(name: string, value: string): void;
    addEventListener(name: string, fn: (ev?: unknown) => Promise<void> | void): void;
    append(...kids: ProbeNode[]): void;
    appendChild(kid: ProbeNode): void;
    blur(): void;
    readonly firstElementChild: ProbeNode | undefined;
  };
  const byId = new Map<string, ProbeNode>();
  const makeNode = (): ProbeNode => {
    const el: ProbeNode = {
      nodeType: 1,
      attrs: {},
      dataset: {},
      children: [],
      listeners: {},
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      textContent: '',
      setAttribute(name, value) {
        el.attrs[name] = String(value);
        if (name === 'id') {
          el.id = String(value);
          byId.set(String(value), el);
        }
      },
      addEventListener(name, fn) {
        el.listeners[name] = fn;
      },
      append(...kids) {
        el.children.push(...kids);
      },
      appendChild(kid) {
        el.children.push(kid);
      },
      blur() {
        el.blurred = true;
      },
      get firstElementChild() {
        return el.children.find((kid) => kid && kid.nodeType === 1);
      },
    };
    return el;
  };

  const script = [
    coreScript('/dsh-pet-7340', {
      voices: [{ id: 'edge/zh-CN-XiaoyiNeural', name: '晓伊', tag: '女 · 活泼', provider: 'Edge' }],
      defaultVoice: 'edge/zh-CN-XiaoyiNeural',
      fonts: ['candy', 'yahei'],
      displays: ['desktop'],
      corners: ['bottom-right'],
      physics: {},
      font: {},
      weights: { idle: 10, turn: 5, move: 5 },
      powerContextProviderId: POWERCONTEXT_MEMORY_ID,
    }),
    widgetsScript(),
    overlayScript(),
    globalsScript(),
    petsScript(),
    'globalThis.__probe = { state, pickGlobals, petsBody, voiceCard, codexBridgeCard, formatWorkSource };',
  ].join('\n');

  const ctx: Record<string, unknown> = {
    document: {
      createElement: makeNode,
      createElementNS: makeNode,
      createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    location: { hash: '#token=test-tok', pathname: '/standalone-ai/' },
    history: { replaceState() {} },
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        codexWatchEnabled: true,
        trackedFiles: 1,
        watchedRoots: [{ path: '/Users/demo/.codex/sessions', exists: true }],
        antigravityWatchEnabled: true,
        antigravityTrackedFiles: 2,
        antigravityWatchedRoots: [{ path: '/Users/demo/.gemini/antigravity/brain', exists: true }],
        lastEventAt: '2026-12-06T10:00:00.000Z',
        lastEventSource: 'antigravity-watcher',
        currentState: 'working',
        currentTask: '更新设置页',
      }),
    }),
  };
  runInNewContext(script, ctx);

  const api = ctx.__probe as {
    state: { globals: Record<string, unknown>; pets: Record<string, unknown[]> };
    pickGlobals(main: Record<string, unknown>): Record<string, unknown>;
    petsBody(): Record<string, unknown>;
    voiceCard(): ProbeNode;
    codexBridgeCard(): ProbeNode;
    formatWorkSource(source: string): string;
  };

  // 默认值与兼容回落
  const defaults = api.pickGlobals({ voiceEnabled: true });
  assert.equal(defaults.voiceManualWhisperEnabled, true, '未显式配置时继承 voiceEnabled');
  assert.equal(defaults.antigravityWatchEnabled, true);
  assert.equal(defaults.voiceHotkeyEnabled, true);
  assert.equal(defaults.voiceHotkey, 'Alt+Space');
  assert.equal(defaults.voiceHotkeyMode, 'vad');
  assert.equal(defaults.voiceSilenceMs, 1200);
  assert.equal(defaults.voiceAutoSend, true);

  // 显式覆盖并验证 petsBody 提交字段
  api.state.globals = api.pickGlobals({
    voiceEnabled: true,
    voiceManualWhisperEnabled: false,
    antigravityWatchEnabled: false,
    voiceHotkeyEnabled: true,
    voiceHotkey: 'F8',
    voiceHotkeyMode: 'toggle',
    voiceSilenceMs: 2400,
    voiceAutoSend: false,
  });
  api.state.pets = { main: [] };
  const body = api.petsBody();
  assert.equal(body.voiceManualWhisperEnabled, false);
  assert.equal(body.antigravityWatchEnabled, false);
  assert.equal(body.voiceHotkey, 'F8');
  assert.equal(body.voiceHotkeyMode, 'toggle');
  assert.equal(body.voiceSilenceMs, 2400);
  assert.equal(body.voiceAutoSend, false);

  // 语音卡片渲染与快捷键录入 / 重置
  const collectIds = (node: ProbeNode, out: Record<string, ProbeNode> = {}): Record<string, ProbeNode> => {
    const id = node.id || node.attrs?.id;
    if (id) out[id] = node;
    for (const kid of node.children ?? []) {
      if (kid && kid.nodeType === 1) collectIds(kid, out);
    }
    return out;
  };
  const voiceNodes = collectIds(api.voiceCard());
  for (const id of [
    'g-voice',
    'g-voice-manual-whisper',
    'g-voice-hotkey-enabled',
    'g-voice-hotkey',
    'g-voice-hotkey-reset',
    'g-voice-hotkey-mode',
    'g-voice-silence-ms',
    'g-voice-auto-send',
  ]) {
    assert.ok(voiceNodes[id], `voiceCard missing control ${id}`);
  }
  const hotkeyInput = voiceNodes['g-voice-hotkey'];
  hotkeyInput.listeners.keydown({
    key: 'v',
    code: 'KeyV',
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(hotkeyInput.value, 'Ctrl+Shift+V');
  assert.equal(api.state.globals.voiceHotkey, 'Ctrl+Shift+V');

  voiceNodes['g-voice-hotkey-reset'].listeners.click();
  assert.equal(hotkeyInput.value, 'Alt+Space');
  assert.equal(api.state.globals.voiceHotkey, 'Alt+Space');

  hotkeyInput.listeners.keydown({
    key: 'Escape',
    code: 'Escape',
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(hotkeyInput.blurred, true);

  // Antigravity 联动卡片与遥测渲染
  assert.equal(api.formatWorkSource('antigravity-watcher'), 'Antigravity 日志监听 (antigravity-watcher)');
  api.codexBridgeCard();
  await settle();
  assert.ok(byId.has('g-antigravity-watch'));
  assert.match(byId.get('g-agy-watch-state')!.textContent, /Antigravity 自动监听：运行中（已追踪 2 个近期会话日志）/);
  assert.match(byId.get('g-codex-last-event')!.textContent, /Antigravity 日志监听 \(antigravity-watcher\)/);
});

test('自定义语音合成（TTS / MiMo）UI：填入 ASR 地址、克隆自动切模型、上传样本、试听、保存与清密钥', async () => {
  const page = await setupPage();
  await settle();

  assert.equal(page.element('tts-enabled').checked, true);
  assert.equal(page.element('tts-base-url').value, 'https://tts.example.test/v1');
  assert.equal(page.element('tts-model').value, 'mimo-v2.5-tts');
  assert.equal(page.element('tts-voice').value, 'mimo_default');
  assert.equal(page.element('tts-key-state').textContent, '已保存 · 不回显');
  assert.equal(page.element('tts-sample-path').value, '/tmp/dsh-pet/tts-samples/saved.wav');
  assert.equal(page.element('tts-sample-clear').hidden, false);

  // 填入上方 ASR 地址
  page.element('asr-base-url').value = 'https://mimo.example.test/v1';
  page.element('tts-fill-asr').listeners.click();
  assert.equal(page.element('tts-base-url').value, 'https://mimo.example.test/v1');

  // 音色切为 __clone__ 自动切至克隆模型，切回预设恢复原模型
  page.element('tts-voice').value = '__clone__';
  page.element('tts-voice').listeners.input();
  assert.equal(page.element('tts-model').value, 'mimo-v2.5-tts-voiceclone');

  page.element('tts-voice').value = 'mimo_default';
  page.element('tts-voice').listeners.input();
  assert.equal(page.element('tts-model').value, 'mimo-v2.5-tts');

  // 上传参考音频样本自动切回 __clone__ + voiceclone 模型
  const sampleFile = page.element('tts-sample-file');
  sampleFile.files = [{ name: 'voice.wav', base64: 'UklGRg==' }];
  sampleFile.listeners.change();
  await settle();
  const sampleReqs = page.requests.filter(({ url }) => url === '/standalone-ai/tts-sample');
  assert.equal(sampleReqs.length, 1);
  assert.equal(sampleReqs[0].options.headers['X-DSH-Pet-Token'], 'process-capability');
  assert.equal(page.element('tts-sample-path').value, '/tmp/dsh-pet/tts-samples/ref-sample.wav');
  assert.equal(page.element('tts-voice').value, '__clone__');
  assert.equal(page.element('tts-model').value, 'mimo-v2.5-tts-voiceclone');

  // 测试并试听
  page.element('tts-api-key').value = 'draft-tts-key';
  page.element('tts-test-btn').listeners.click();
  await settle();
  const ttsTests = page.requests.filter(({ url }) => url === '/standalone-ai/test-tts');
  assert.equal(ttsTests.length, 1);
  assert.equal(ttsTests[0].options.headers['X-DSH-Pet-Token'], 'process-capability');
  assert.match(page.element('tts-test-result').textContent, /合成成功/);

  // 提交表单保存 tts 并清空密钥框
  await page.element('settings').listeners.submit({ preventDefault() {} });
  await settle();
  const savedTts = page.lastAiBody().tts as Record<string, unknown>;
  assert.equal(savedTts.enabled, true);
  assert.equal(savedTts.protocol, 'mimo-chat-audio');
  assert.equal(savedTts.baseUrl, 'https://mimo.example.test/v1');
  assert.equal(savedTts.model, 'mimo-v2.5-tts-voiceclone');
  assert.equal(savedTts.voice, '__clone__');
  assert.equal(savedTts.apiKey, 'draft-tts-key');
  assert.equal(page.element('tts-api-key').value, '');

  // 删除 TTS 密钥（需确认框）
  page.element('tts-key-delete').listeners.click();
  await settle();
  page.lastDialogActions()[1].listeners.click();
  await settle();
  assert.equal(page.lastAiBody().clearTtsKey, true);
  assert.equal(page.element('tts-key-state').textContent, '尚未设置');
  assert.equal(page.element('tts-key-actions').hidden, true);

  // 清除参考音频样本
  page.element('tts-sample-clear').listeners.click();
  await settle();
  assert.equal(page.lastAiBody().clearTtsSample, true);
  assert.equal(page.element('tts-sample-clear').hidden, true);
});
