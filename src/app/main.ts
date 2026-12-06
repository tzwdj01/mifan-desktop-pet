/**
 * dsh-pet 独立应用主进程：同一个 Electron 进程里装本机 HTTP 服务、插件宿主半侧与桌面 Helper。
 * 只做启动装配与日志落盘：不实现路由（见 router.ts），不实现窗口/托盘/物理（复用桌面 Helper）。
 * 依赖宿主半侧的 apply()、standalone 的配置与安全模块，以及 runtime/electron-helper/main.js。
 * 始终成立：端口先于 Helper 就位（它在 ready 前就要用配置地址），令牌只经请求头与环境变量传递。
 * @module dsh-pet/src/app/main
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { flattenPetList, readAllConfig } from '../host/config.ts';
import { dshHomeDir } from '../host/helper-process.ts';
import { createHotUpdateManager } from '../host/hot-update/manager.ts';
import { apply } from '../host/index.ts';
import { createFileLogger, setDefaultLogger } from '../host/log-file.ts';
import { BUNDLED_ROOT, resolvePackagePath } from '../host/paths.ts';
import { createStandaloneAi } from '../standalone/ai-provider.ts';
import { createStandaloneAttachments } from '../standalone/attachments.ts';
import { packageVersion } from '../standalone/check.ts';
import { createStandaloneContext, type RegisteredRoute } from '../standalone/context.ts';
import { configPathsFor } from '../standalone/options.ts';
import { createRequestSecurity } from '../standalone/request-security.ts';
import { writeStandaloneRuntime } from '../standalone/runtime-state.ts';

import type { CoreBootOptions } from './bootstrap.ts';
import { installDesktopAuth, type DesktopSession } from './desktop-auth.ts';
import { startRouter } from './router.ts';
import { ROUTE_SEGMENT } from '../shared/constants.ts';

/**
 * `electron` 由 Electron 运行时提供，不是本包依赖；只声明实际用到的成员。
 * 静态 `import 'electron'` 会让 `tsc --noEmit` 找不到类型而整仓变红。
 */
interface WebContentsLike {
  on(
    event: 'console-message',
    listener: (event: unknown, level: number, message: string, line: number, sourceId: string) => void,
  ): void;
}
interface ElectronApp {
  whenReady(): Promise<void>;
  requestSingleInstanceLock(): boolean;
  exit(code?: number): void;
  on(event: 'web-contents-created', listener: (event: unknown, contents: WebContentsLike) => void): void;
  on(event: 'second-instance', listener: () => void): void;
  on(event: 'will-quit', listener: () => void): void;
}
const { app, session } = createRequire(import.meta.url)('electron') as {
  app: ElectronApp;
  session: { defaultSession: DesktopSession };
};

/** 包根目录：与 helper-process.ts 的 packageRoot 同一口径（模块所在目录的上一级） */
const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, '..');

const log = (message: string): void => console.log(`[mifan-pet-app] ${message}`);

function resolveEffectiveVersion(bundledRoot: string): string {
  const pkgPath = resolvePackagePath('package.json');
  const ver = packageVersion(resolve(pkgPath, '..'));
  if (ver && ver !== '0.0.0') return ver;
  return packageVersion(bundledRoot);
}

/**
 * 启动应用核心（由不可变引导入口 bootstrap.ts 在完成单实例锁与热更新选路后调用）。
 *
 * 外层必须 `await`：端口要在 `require(helperMain)` 之前确定（Helper 在 ready 回调里就要用配置地址），
 * 而 Helper 又必须在 ready 之前被 require（内部有 `app.commandLine.appendSwitch`，ready 后再加不生效）。
 */
export async function bootApp(options?: CoreBootOptions): Promise<void> {
  const bundledRoot = options?.bundledRoot ?? BUNDLED_ROOT;
  const bundledVersion = packageVersion(bundledRoot);
  const currentVersion = resolveEffectiveVersion(bundledRoot);
  const configRoot = existsSync(join(packageRoot, 'assets', 'config.jsonc')) ? packageRoot : bundledRoot;
  const helperMain = resolvePackagePath('runtime', 'electron-helper', 'main.js');
  const helperIndexHtml = resolvePackagePath('runtime', 'electron-helper', 'index.html');
  // 独立应用没有控制台：插件日志、standalone 日志与同进程 Helper/渲染端的 console 全部落盘。
  // 原始 console 方法要先快照——包装后的 console 会转给文件 logger，logger 的 base 必须指向原始方法，
  // 否则 logger → console → logger 无限递归。
  const logFile = join(dshHomeDir(), 'dsh-pet', 'logs.txt');
  const rawConsole = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
    debug: console.debug.bind(console),
  };
  const logger = createFileLogger({
    file: logFile,
    base: rawConsole,
    debugEnabled: process.env.DSH_PET_LOG_DEBUG === '1',
  });
  const toLine = (args: unknown[]): string => args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
  for (const level of ['info', 'warn', 'error', 'debug'] as const) {
    console[level] = (...args: unknown[]): void => {
      rawConsole[level](...args);
      logger[level](toLine(args));
    };
  }
  console.log = (...args: unknown[]): void => {
    rawConsole.log(...args);
    logger.info(toLine(args));
  };
  // 纯模块（config/chat/whisper）没有 ctx.logger，靠默认出口落盘
  setDefaultLogger(logger);

  const routes: RegisteredRoute[] = [];
  let port = 0;

  // 与 CLI 同一套安全模型：令牌只经「配置页地址的 #token=」递给浏览器，不进日志
  const security = createRequestSecurity();
  const attachments = createStandaloneAttachments(join(dshHomeDir(), 'dsh-pet'));
  const ai = createStandaloneAi(dshHomeDir(), logger, { attachments });
  const context = createStandaloneContext({
    port: () => port,
    logger,
    routes,
    ai,
    attachments,
    authenticatedUrl: security.authenticatedUrl,
  });

  const hotUpdate = createHotUpdateManager({
    dshHome: dshHomeDir(),
    bundledRoot,
    bundledVersion,
    activeOverlayVersion: options?.activeOverlayVersion ?? null,
    electronVersion: process.versions.electron || '0.0.0',
    getMirrorConfig: () => {
      try {
        const mainCfg = readAllConfig(configPathsFor(configRoot, dshHomeDir())).main;
        return {
          enabled: mainCfg?.updateMirrorEnabled === true,
          url: typeof mainCfg?.updateMirrorUrl === 'string' ? mainCfg.updateMirrorUrl : '',
        };
      } catch {
        return { enabled: false, url: '' };
      }
    },
    onRestart: options?.relaunchApp,
    log,
  });

  const buildStatus = (boundPort: number): Record<string, unknown> =>
    status(boundPort, configRoot, currentVersion, bundledVersion, options?.activeOverlayVersion ?? null);
  const buildLandingPage = (boundPort: number): string => landingPage(boundPort, buildStatus(boundPort));

  const server = await startRouter(routes, {
    security,
    ai,
    log,
    status: buildStatus,
    landingPage: buildLandingPage,
    currentVersion,
    updateStateFile: join(dshHomeDir(), 'dsh-pet', 'update-state.json'),
    hotUpdate,
  });
  port = server.port;
  const origin = `http://127.0.0.1:${port}`;
  log(`本机服务 ${origin}`);
  let releaseRuntime: () => void = () => {};
  try {
    releaseRuntime = writeStandaloneRuntime(dshHomeDir(), {
      port,
      token: security.token,
      settingsUrl: security.authenticatedUrl(origin),
      pluginRoot: packageRoot,
    });
  } catch (error) {
    log(`写入 standalone-runtime.json 失败：${error instanceof Error ? error.message : String(error)}`);
  }

  // 先把「我自己就是应用」告诉插件，再 apply：apply 内部据此短路 spawn 与下载
  process.env.DSH_PET_IN_PROCESS = '1';
  process.env.DSH_PET_APP_MODE = '1';
  // 独立模式点首项打开的是本机 AI 设置页，不是 DSH 站点：形态必须显式标成 standalone。
  process.env.DSH_PET_OPEN_TARGET = 'standalone';
  // 不注入宿主 PID：helper 的「宿主没了就退出」只对双进程有意义，同进程里设了会自己杀自己
  delete process.env.DSH_PET_HOST_PID;
  process.env.DSH_PET_CONFIG_URL = `${origin}${ROUTE_SEGMENT}/config`;
  // 右键「打开 AI 设置」用它：带令牌的配置页（与 CLI 行为一致）。裸 origin 在应用里没有页面可看。
  process.env.DSH_PET_SITE_URL = security.authenticatedUrl(origin);
  if (!process.env.DSH_PET_SCALE) process.env.DSH_PET_SCALE = '1';

  apply(context.ctx);
  log(`apply() 完成：routes=${routes.length} 失败=${context.failures.length}`);

  // helper 读它决定建几个窗口与 macOS 是否显示 Dock 图标；读不到时各自回落默认
  process.env.DSH_PET_PETS = JSON.stringify(desktopPets(configRoot));
  process.env.DSH_PET_SHOW_DOCK = readShowDockFlag(configRoot) ? '1' : '0';

  // 同进程跑 Helper：建窗、托盘、IPC、碰撞都在它内部完成（CJS，需要 require）。
  // 渲染端日志必须转出来——打包后的应用没有控制台，渲染端报错只会表现成「窗口透明」。
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', (_e, level, message, line, source) => {
      log(`渲染端[${level}] ${message} (${source}:${line})`);
    });
  });
  // 必须早于 Helper 的 whenReady 回调建出 file 渲染页。
  void app.whenReady().then(() => {
    installDesktopAuth(session.defaultSession, origin, helperIndexHtml, security.token);
    options?.markHealthy?.();
  });
  process.env.DSH_PET_APP_TOKEN = security.token;
  try {
    createRequire(import.meta.url)(helperMain);
  } finally {
    delete process.env.DSH_PET_APP_TOKEN;
  }

  app.on('second-instance', () => log('已有一个实例在运行，忽略本次启动'));
  app.on('will-quit', () => {
    try {
      releaseRuntime();
    } catch {
      /* 忽略清理 runtime 状态文件异常 */
    }
    // 退出前把最后一批日志刷出去（定时器最多 1s，这里显式补一次）
    void logger.flush();
    logger.dispose();
    void ai.dispose();
    void context.dispose().catch(() => undefined);
    void server.close().catch(() => undefined);
  });
}

/**
 * 桌面可见宠物清单（[{id,size}]）。
 * 与 `src/host/index.ts` 的 isDesktopVisible 同口径：display 含 desktop/both 才建窗。
 */
function desktopPets(configRoot: string): Array<{ id: string; size: number }> {
  try {
    const pets = flattenPetList(readAllConfig(configPathsFor(configRoot, dshHomeDir())));
    const desktop = pets
      .filter((pet) => pet.display === 'desktop' || pet.display === 'both')
      .map((pet) => ({ id: String(pet.id), size: Number(pet.size) }));
    log(`桌面宠物 ${JSON.stringify(desktop)}`);
    return desktop;
  } catch (error) {
    log(`读配置失败（回落单窗）：${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/** 读取 macOS Dock 图标显示开关（默认 true）。 */
function readShowDockFlag(configRoot: string): boolean {
  try {
    return readAllConfig(configPathsFor(configRoot, dshHomeDir())).main?.showDockIcon !== false;
  } catch {
    return true;
  }
}

/** 状态接口与落地页共用的数据源；配置读不出来时如实显示 0 只，不让页面 500。 */
function status(
  port: number,
  configRoot: string,
  currentVersion: string,
  bundledVersion: string,
  activeOverlayVersion: string | null,
): Record<string, unknown> {
  const paths = configPathsFor(configRoot, dshHomeDir());
  let pets: Array<Record<string, unknown>> = [];
  try {
    pets = flattenPetList(readAllConfig(paths));
  } catch {
    /* 落地页/状态接口不该因配置坏掉而 500：下面如实显示 0 只 */
  }
  return {
    name: 'dsh-pet-app',
    version: currentVersion,
    bundledVersion,
    activeOverlayVersion,
    pid: process.pid,
    port,
    pluginRoot: packageRoot,
    configFile: paths.userFile,
    pets: pets.map((pet) => ({ id: pet.id, name: pet.name, display: pet.display })),
  };
}

/** 落地页：配置项只能改文件，可视化配置在 /standalone-ai/（需令牌）。 */
function landingPage(port: number, info: Record<string, unknown>): string {
  const pets = (info.pets as Array<Record<string, unknown>>) ?? [];
  const petLines = pets.length
    ? pets
        .map((pet) => `<li>${escapeHtml(String(pet.name ?? pet.id))}（${escapeHtml(String(pet.display))}）</li>`)
        .join('')
    : '<li>（未读到宠物，检查配置文件）</li>';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>米饭桌宠</title>
<style>
  body{font:14px/1.7 "Segoe UI",system-ui,sans-serif;margin:0;padding:32px;background:#f6f8fa;color:#1f2328}
  main{max-width:720px;margin:0 auto;background:#fff;border:1px solid #d0d7de;border-radius:12px;padding:28px 32px}
  h1{font-size:20px;margin:0 0 4px} .sub{color:#656d76;margin-bottom:20px}
  h2{font-size:14px;margin:22px 0 6px} code{background:#f6f8fa;border:1px solid #d0d7de;border-radius:6px;padding:1px 6px;font-size:12px}
  ul{margin:6px 0;padding-left:20px} a{color:#0969da}
</style></head>
<body><main>
  <h1>米饭桌宠</h1>
  <div class="sub">版本 ${escapeHtml(String(info.version))} · 端口 ${port}</div>
  <h2>宠物</h2><ul>${petLines}</ul>
  <h2>配置文件</h2>
  <p><code>${escapeHtml(String(info.configFile))}</code></p>
  <p>改完配置后从托盘退出、重新打开应用即可生效。</p>
  <h2>米饭设置</h2>
  <p>AI 模型、语音与密钥的配置页需要令牌，请<strong>右键米饭 →「打开米饭设置」</strong>，会直接打开已授权的页面。</p>
  <h2>状态</h2>
  <p><a href="/health">/health</a> · <a href="/standalone-ai/">配置页（未授权时读写会返回 403）</a></p>
</main></body></html>`;
}

/** HTML 转义：落地页拼字符串用。 */
function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  );
}
