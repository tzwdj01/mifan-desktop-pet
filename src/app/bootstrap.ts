/**
 * 不可变应用引导入口（始终打包成单文件 lib/app.js，零外部 chunk 依赖）。
 * 负责单实例互斥、读取 ~/.dsh/dsh-pet/hot-update/state.json 决定加载热更覆写层或内置 app-core.js，
 * 若覆写层加载或启动期抛出异常则自动回滚至上一可用版本或内置应用并兜底拉起。
 * @module dsh-pet/src/app/bootstrap
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decideBootTarget, hotUpdateRoot, markBootHealthy, recordBootCrashRollback } from '../host/hot-update/state.ts';

interface BootstrapElectronApp {
  requestSingleInstanceLock(): boolean;
  relaunch(): void;
  quit(): void;
  exit(code?: number): void;
}

export interface CoreBootOptions {
  bundledRoot?: string;
  activeOverlayVersion?: string | null;
  markHealthy?: () => void;
  relaunchApp?: () => void;
}

interface CoreModule {
  bootApp?: (options?: CoreBootOptions) => Promise<void>;
}

const { app } = createRequire(import.meta.url)('electron') as { app: BootstrapElectronApp };

function readPackageVersion(rootDir: string): string {
  try {
    const parsed = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function resolveDshHome(): string {
  const custom = process.env.DSH_HOME?.trim();
  if (custom) return resolve(custom);
  const userHome = process.env.USERPROFILE || process.env.HOME || homedir();
  return join(userHome, '.dsh');
}

async function launchCore(entryFile: string, options: CoreBootOptions): Promise<void> {
  const mod = (await import(pathToFileURL(entryFile).href)) as CoreModule;
  if (typeof mod.bootApp !== 'function') {
    throw new Error(`missing bootApp() export in ${entryFile}`);
  }
  await mod.bootApp(options);
}

async function runBootstrap(): Promise<void> {
  const bundledRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const bundledVersion = readPackageVersion(bundledRoot);
  const dshHome = resolveDshHome();
  const hotRoot = hotUpdateRoot(dshHome);

  process.env.DSH_PET_BUNDLED_ROOT = bundledRoot;

  const relaunchApp = (): void => {
    setTimeout(() => {
      app.relaunch();
      app.quit();
    }, 150);
  };

  let target = decideBootTarget({ hotRoot, bundledRoot, bundledVersion });
  let healthy = false;

  const makeMarkHealthy = (overlayVer: string | null) => (): void => {
    if (healthy) return;
    healthy = true;
    if (overlayVer) {
      markBootHealthy({ hotRoot, version: overlayVer, bundledVersion });
    }
  };

  if (target.rolledBackFrom) {
    console.error(`[mifan-pet-bootstrap] rolled back unstable overlay v${target.rolledBackFrom}`);
  }

  try {
    await launchCore(target.entryFile, {
      bundledRoot,
      activeOverlayVersion: target.overlayVersion,
      markHealthy: makeMarkHealthy(target.overlayVersion),
      relaunchApp,
    });
  } catch (error) {
    if (target.mode === 'overlay') {
      console.error(
        `[mifan-pet-bootstrap] overlay v${target.version} failed during boot, rolling back:`,
        error instanceof Error ? error.stack || error.message : String(error),
      );
      target = recordBootCrashRollback({
        hotRoot,
        failedVersion: target.version,
        bundledRoot,
        bundledVersion,
      });
      await launchCore(target.entryFile, {
        bundledRoot,
        activeOverlayVersion: target.overlayVersion,
        markHealthy: makeMarkHealthy(target.overlayVersion),
        relaunchApp,
      });
      return;
    }
    throw error;
  }
}

const locked = app.requestSingleInstanceLock();
if (!locked) {
  app.exit(0);
} else {
  await runBootstrap();
}
