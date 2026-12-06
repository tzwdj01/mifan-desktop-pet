/**
 * 设置页启动：分区切换、初次加载与保存按钮接线。
 *
 * 配置页把桌宠与 AI 两块放在同一个面板里，各自加载各自的接口：桌宠读 /config，
 * AI 读 /standalone-ai/settings，两套保存互不影响。
 * 缺令牌时只提示、不发任何请求——本页所有写操作都依赖那次运行有效的凭证。
 * @module dsh-pet/src/standalone/settings-page/script/boot
 */

/** 生成启动片段。 */
export function bootScript(): string {
  return `
let protocolSelect = null;
let serviceSelect = null;
let asrPresetSelect = null;
let asrProtocolSelect = null;

function mountProtocolSelect() {
  const host = byId('protocol-host');
  if (!host) return;
  protocolSelect = createSelect(
    [
      { value: 'openai-compatible', label: 'OpenAI 兼容' },
      { value: 'anthropic', label: 'Anthropic' },
    ],
    'openai-compatible',
    () => forgetModelOptions(),
  );
  protocolSelect.root.firstElementChild.setAttribute('aria-labelledby', 'protocol-label');
  host.append(protocolSelect.root);
}

function mountServiceSelect() {
  const host = byId('service-host');
  if (!host) return;
  // 选项由 populateAi 读到的服务商目录重填；这里先给一项，避免首帧空白。
  serviceSelect = createSelect([{ value: 'custom', label: '自定义' }], 'custom', (picked) => {
    onServicePicked(picked);
  });
  serviceSelect.root.firstElementChild.setAttribute('aria-labelledby', 'service-label');
  host.append(serviceSelect.root);
}

function mountAsrSelects() {
  const presetHost = byId('asr-preset-host');
  if (presetHost) {
    asrPresetSelect = createSelect([{ value: 'custom', label: '自定义' }], 'custom', (picked) => {
      onAsrPresetPicked(picked);
    });
    asrPresetSelect.root.firstElementChild.setAttribute('aria-labelledby', 'asr-preset-label');
    presetHost.append(asrPresetSelect.root);
  }
  const protoHost = byId('asr-protocol-host');
  if (protoHost) {
    asrProtocolSelect = createSelect(
      [
        { value: 'transcriptions', label: '标准转写（/audio/transcriptions）' },
        { value: 'chat-audio', label: 'Chat Audio（/chat/completions · MiMo 等）' },
      ],
      'transcriptions',
      () => {
        if (typeof markDirty === 'function') markDirty(true);
      },
    );
    asrProtocolSelect.root.firstElementChild.setAttribute('aria-labelledby', 'asr-protocol-label');
    protoHost.append(asrProtocolSelect.root);
  }
}

function applyConfigSection(section) {
  const target = section || state.configSection || 'pet-basic';
  state.configSection = target;
  const isAi = target.indexOf('ai-') === 0;
  const petCards = byId('pet-cards');
  const petFooter = byId('pet-footer');
  const settingsForm = byId('settings');
  if (petCards) petCards.hidden = isAi;
  if (petFooter) petFooter.hidden = isAi;
  if (settingsForm) settingsForm.hidden = !isAi;
  for (const node of document.querySelectorAll('[data-pet-section]')) {
    const sec = node.dataset ? node.dataset.petSection : '';
    node.hidden = isAi || (sec !== target && !(state.entry !== 'main' && sec === 'pet-pack-note'));
  }
  for (const node of document.querySelectorAll('[data-ai-section]')) {
    const sec = node.dataset ? node.dataset.aiSection : '';
    node.hidden = !isAi || sec !== target;
  }
  const scroll = byId('config-scroll');
  if (scroll) scroll.scrollTop = 0;
}

function expandNavGroupForCell(cell) {
  const parent = cell && cell.parentNode;
  if (!parent || !parent.id) return;
  parent.hidden = false;
  for (const head of document.querySelectorAll('.navGroupHead')) {
    if (head.dataset && head.dataset.target === parent.id) {
      head.setAttribute('aria-expanded', 'true');
    }
  }
}

function selectTab(name, section) {
  const targetSection = name === 'config' ? (section || state.configSection || 'pet-basic') : '';
  for (const cell of document.querySelectorAll('[data-tab]')) {
    const cellSection = cell.dataset ? cell.dataset.section || '' : '';
    const active = cell.dataset.tab === name && (name !== 'config' || !cellSection || cellSection === targetSection);
    cell.setAttribute('aria-selected', active ? 'true' : 'false');
    if (active) expandNavGroupForCell(cell);
    const panel = byId('panel-' + cell.dataset.tab);
    if (panel) panel.hidden = cell.dataset.tab !== name;
    if (active && cell.dataset.title) {
      const title = byId('page-title');
      if (title) title.textContent = cell.dataset.title;
    }
  }
  if (name === 'config') applyConfigSection(targetSection);
}

function wireTabs() {
  for (const head of document.querySelectorAll('.navGroupHead')) {
    head.addEventListener('click', () => {
      const targetId = head.dataset ? head.dataset.target : '';
      const sub = targetId ? byId(targetId) : null;
      const expanded = head.getAttribute('aria-expanded') !== 'false';
      const nextExpanded = !expanded;
      head.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
      if (sub) sub.hidden = !nextExpanded;
    });
  }
  const cells = Array.prototype.slice.call(document.querySelectorAll('.navCell'));
  cells.forEach((cell, index) => {
    cell.addEventListener('click', () => selectTab(cell.dataset.tab, cell.dataset.section));
    cell.addEventListener('keydown', (event) => {
      const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
      const backward = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
      if (!forward && !backward) return;
      event.preventDefault();
      const step = forward ? 1 : -1;
      const next = cells[(index + step + cells.length) % cells.length];
      selectTab(next.dataset.tab, next.dataset.section);
      next.focus();
    });
  });
}

async function loadVoiceCatalog() {
  // 音色与识别实现都是宿主目录：注册了哪些实现，页面就列哪些。
  // 拉不到就回落构建期注入的内置清单，至少内置实现还能选。
  try {
    const body = await callApi('GET', '/voice/voices');
    if (body && Array.isArray(body.providers)) {
      state.voiceOptions = body.providers.flatMap((group) =>
        (group.voices || []).map((voice) => ({
          id: voice.id,
          name: voice.name,
          tag: voice.tag || '',
          provider: group.name,
        })),
      );
    }
  } catch {
    /* 回落内置清单 */
  }
  try {
    const body = await callApi('GET', '/voice/hear-providers');
    if (body && Array.isArray(body.providers)) state.speechProviders = body.providers;
  } catch {
    /* 回落空列表：下拉只显示当前值 */
  }
  try {
    const body = await callApi('GET', '/memory/providers');
    if (body && Array.isArray(body.providers)) state.memoryProviders = body.providers;
  } catch {
    /* 回落空列表：下拉只显示当前值 */
  }
}

async function loadPets() {
  const status = byId('pet-status');
  setStatus(status, '正在读取本机配置…');
  try {
    const config = await callApi('GET', '/config');
    const meta = await callApi('GET', '/config/meta').catch(() => null);
    if (!config || config.ok === false || !config.main) throw new Error('读取配置失败：宿主没有返回可用的配置。');
    state.meta = meta;
    initDrafts(config);
    renderPetsPanel();
    byId('pet-save').disabled = false;
    setStatus(status, '');
  } catch (error) {
    setStatus(status, (error && error.message) || String(error), 'error');
  }
}

async function loadAi() {
  const status = byId('status');
  try {
    populateAi(await aiRequest('GET'));
    byId('save').disabled = false;
    setStatus(status, '设置只在本机保存。');
  } catch (error) {
    setStatus(status, (error && error.message) || String(error), 'error');
  }
}

function boot() {
  wireTabs();
  selectTab('chat');
  // 刷新后地址栏里的令牌已被清掉，此时靠首次访问换来的 HttpOnly cookie 继续；
  // cookie 也没了的时候，各面板自己的请求会失败并显示重新打开设置的提示。
  mountServiceSelect();
  mountProtocolSelect();
  mountAsrSelects();
  wireAiPanel();
  byId('pet-save').addEventListener('click', savePets);
  window.addEventListener('beforeunload', (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
  // 目录先于配置渲染：voiceCard 要用它决定下拉里有哪些音色与识别实现
  loadVoiceCatalog().then(loadPets);
  loadAi();
}
`;
}
