/**
 * 热更新管理器：拉取并验签远端清单、计算差量包、流式下载校验、原子落盘与重启激活。
 * 纯 Node 模块（不直接 import electron），便于单测注入 fetch 与本地 HTTP 验证全链路。
 * @module dsh-pet/src/host/hot-update/manager
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compareSemver } from '../update-check.ts';
import {
  applyMirrorPrefix,
  buildReleaseDownloadUrl,
  HOT_MANIFEST_FILE,
  HOT_MANIFEST_SIG_FILE,
  parseHotUpdateManifest,
  planHotUpdateDelta,
  verifyManifestSignature,
  type HotUpdateDeltaPlan,
  type HotUpdateManifest,
  type MirrorConfig,
} from './manifest.ts';
import { isSafePackPath, sha256Buffer, sha256File, unpackMpack } from './pack.ts';
import { HOT_UPDATE_PUBLIC_KEY_PEM } from './public-key.ts';
import { activateStagedOverlay, hotUpdateRoot, overlayVersionDir } from './state.ts';

export type HotUpdatePhase = 'idle' | 'checking' | 'downloading' | 'verifying' | 'extracting' | 'ready' | 'error';

export interface HotUpdateStatus {
  phase: HotUpdatePhase;
  targetVersion?: string;
  readyVersion?: string;
  downloadedBytes: number;
  totalBytes: number;
  message?: string;
  bundledVersion: string;
  activeOverlayVersion: string | null;
  canRestart: boolean;
}

export interface HotUpdateProbeResult {
  hotUpdateAvailable: boolean;
  hotUpdateBytes?: number;
  hotUpdateReason?: string;
}

export interface HotUpdateManagerOptions {
  dshHome: string;
  bundledRoot: string;
  bundledVersion: string;
  activeOverlayVersion: string | null;
  electronVersion: string;
  getMirrorConfig?: () => MirrorConfig;
  publicKeyPem?: string;
  fetchImpl?: typeof fetch;
  onRestart?: () => void;
  log?: (message: string) => void;
}

export interface HotUpdateManager {
  probeVersion: (version: string) => Promise<HotUpdateProbeResult>;
  applyUpdate: (version?: string) => Promise<HotUpdateStatus>;
  status: () => HotUpdateStatus;
  restart: () => boolean;
}

interface VerifiedManifest {
  manifest: HotUpdateManifest;
  rawBytes: Buffer;
}

const MANIFEST_TIMEOUT_MS = 12_000;
const PACK_TIMEOUT_MS = 90_000;

async function readResponseBufferWithProgress(
  response: Response,
  onChunk?: (chunkBytes: number) => void,
): Promise<Buffer> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const parts: Buffer[] = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          parts.push(buf);
          onChunk?.(buf.length);
        }
      }
      return Buffer.concat(parts);
    } finally {
      reader.releaseLock();
    }
  }
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.length > 0) onChunk?.(buf.length);
  return buf;
}

/**
 * 创建热更新管理器，供本机服务与更新检查接口共享。
 *
 * @param options - 路径、版本、镜像配置读取函数及可注入 fetch/重启回调。
 * @returns 热更新管理器实例。
 */
export function createHotUpdateManager(options: HotUpdateManagerOptions): HotUpdateManager {
  const fetchImpl = options.fetchImpl ?? fetch;
  const publicKeyPem = options.publicKeyPem ?? HOT_UPDATE_PUBLIC_KEY_PEM;
  const hotRoot = hotUpdateRoot(options.dshHome);
  const bundledHashes = new Map<string, string | null>();
  const verifiedCache = new Map<string, VerifiedManifest>();

  let state: HotUpdateStatus = {
    phase: 'idle',
    downloadedBytes: 0,
    totalBytes: 0,
    bundledVersion: options.bundledVersion,
    activeOverlayVersion: options.activeOverlayVersion,
    canRestart: false,
  };
  let lastProbedVersion: string | undefined;
  let inFlightApply: Promise<HotUpdateStatus> | null = null;
  const lastProbePromise: Map<
    string,
    Promise<{ probe: HotUpdateProbeResult; verified?: VerifiedManifest; plan?: HotUpdateDeltaPlan }>
  > = new Map();

  const effectiveVersion = (): string => options.activeOverlayVersion ?? options.bundledVersion;

  const localFileHash = (relPath: string): string | null => {
    if (!isSafePackPath(relPath)) return null;
    if (options.activeOverlayVersion) {
      const overlayFile = join(overlayVersionDir(hotRoot, options.activeOverlayVersion), relPath);
      if (existsSync(overlayFile)) {
        try {
          return sha256File(overlayFile);
        } catch {
          return null;
        }
      }
    }
    if (bundledHashes.has(relPath)) {
      return bundledHashes.get(relPath) ?? null;
    }
    const bundledFile = join(options.bundledRoot, relPath);
    if (!existsSync(bundledFile)) {
      bundledHashes.set(relPath, null);
      return null;
    }
    try {
      const hash = sha256File(bundledFile);
      bundledHashes.set(relPath, hash);
      return hash;
    } catch {
      return null;
    }
  };

  const fetchWithMirrorFallback = async (
    githubUrl: string,
    timeoutMs: number,
    onChunk?: (bytes: number) => void,
  ): Promise<{ ok: true; data: Buffer; viaMirror: boolean } | { ok: false; message: string }> => {
    const mirror = options.getMirrorConfig?.();
    const mirrorUrl = applyMirrorPrefix(githubUrl, mirror);
    const urls = mirrorUrl !== githubUrl ? [mirrorUrl, githubUrl] : [githubUrl];
    let lastErr = '下载失败';
    for (let i = 0; i < urls.length; i += 1) {
      const targetUrl = urls[i];
      const viaMirror = targetUrl !== githubUrl;
      let bytesReported = 0;
      try {
        const res = await fetchImpl(targetUrl, {
          method: 'GET',
          headers: { 'User-Agent': `MifanPet/${effectiveVersion()}` },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          lastErr = `HTTP ${res.status}`;
          continue;
        }
        const data = await readResponseBufferWithProgress(res, (n) => {
          bytesReported += n;
          onChunk?.(n);
        });
        return { ok: true, data, viaMirror };
      } catch (error) {
        if (bytesReported > 0 && onChunk) onChunk(-bytesReported);
        lastErr =
          error instanceof Error && error.name === 'TimeoutError'
            ? '连接超时'
            : error instanceof Error
              ? error.message
              : String(error);
      }
    }
    return { ok: false, message: lastErr };
  };

  const fetchVerifiedManifest = async (
    version: string,
  ): Promise<{ ok: true; value: VerifiedManifest } | { ok: false; reason: string }> => {
    const cleaned = version.trim().replace(/^v/i, '');
    const cached = verifiedCache.get(cleaned);
    if (cached) return { ok: true, value: cached };

    const tag = `v${cleaned}`;
    const manifestUrl = buildReleaseDownloadUrl(tag, HOT_MANIFEST_FILE);
    const sigUrl = buildReleaseDownloadUrl(tag, HOT_MANIFEST_SIG_FILE);

    const fetchDirectBytes = async (url: string): Promise<Buffer | null> => {
      try {
        const res = await fetchImpl(url, {
          method: 'GET',
          headers: { 'User-Agent': `MifanPet/${effectiveVersion()}` },
          signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        return Buffer.from(await res.arrayBuffer());
      } catch {
        return null;
      }
    };

    const mRes = await fetchWithMirrorFallback(manifestUrl, MANIFEST_TIMEOUT_MS);
    if (!mRes.ok) {
      return { ok: false, reason: '该版本暂未附带热更新清单，请使用全量安装包' };
    }
    const sRes = await fetchWithMirrorFallback(sigUrl, MANIFEST_TIMEOUT_MS);
    if (!sRes.ok) {
      return { ok: false, reason: '热更新签名文件缺失，请使用全量安装包' };
    }

    let rawBytes = mRes.data;
    const sigText = sRes.data.toString('utf8');
    if (!verifyManifestSignature(rawBytes, sigText, publicKeyPem)) {
      if (mRes.viaMirror || sRes.viaMirror) {
        const directManifest = await fetchDirectBytes(manifestUrl);
        const directSig = await fetchDirectBytes(sigUrl);
        if (
          directManifest &&
          directSig &&
          verifyManifestSignature(directManifest, directSig.toString('utf8'), publicKeyPem)
        ) {
          rawBytes = directManifest;
        } else {
          return { ok: false, reason: '热更新清单签名校验失败，请通过官方全量包升级' };
        }
      } else {
        return { ok: false, reason: '热更新清单签名校验失败，请通过官方全量包升级' };
      }
    }

    const parsed = parseHotUpdateManifest(rawBytes);
    if (!parsed) {
      return { ok: false, reason: '热更新清单格式无效' };
    }
    if (compareSemver(parsed.version, cleaned) !== 0) {
      return { ok: false, reason: '热更新清单版本号与目标版本不一致' };
    }
    const verified = { manifest: parsed, rawBytes };
    verifiedCache.set(cleaned, verified);
    return { ok: true, value: verified };
  };

  const inspectVersion = async (
    rawVersion: string,
  ): Promise<{ probe: HotUpdateProbeResult; verified?: VerifiedManifest; plan?: HotUpdateDeltaPlan }> => {
    const cleaned = rawVersion.trim().replace(/^v/i, '');
    if (!cleaned) {
      return { probe: { hotUpdateAvailable: false, hotUpdateReason: '目标版本号无效' } };
    }
    const existing = lastProbePromise.get(cleaned);
    if (existing) return existing;

    const task = (async () => {
      if (compareSemver(cleaned, effectiveVersion()) <= 0) {
        return { probe: { hotUpdateAvailable: false, hotUpdateReason: '当前已是该版本或更高版本' } };
      }
      const res = await fetchVerifiedManifest(cleaned);
      if (!res.ok) {
        return { probe: { hotUpdateAvailable: false, hotUpdateReason: res.reason } };
      }
      const plan = planHotUpdateDelta({
        manifest: res.value.manifest,
        electronVersion: options.electronVersion,
        localFileHash,
      });
      if (!plan.eligible) {
        const reason =
          plan.reason === 'electron-upgrade' || plan.reason === 'requires-full-installer'
            ? '新版本包含底层运行环境或外壳变更，需要下载全量安装包'
            : '远端缺少对应补充资源包索引，请下载全量安装包';
        return { probe: { hotUpdateAvailable: false, hotUpdateReason: reason }, verified: res.value, plan };
      }
      lastProbedVersion = cleaned;
      return {
        probe: {
          hotUpdateAvailable: true,
          hotUpdateBytes: plan.downloadBytes,
        },
        verified: res.value,
        plan,
      };
    })().finally(() => {
      lastProbePromise.delete(cleaned);
    });
    lastProbePromise.set(cleaned, task);
    return task;
  };

  const runApply = async (rawTargetVersion?: string): Promise<HotUpdateStatus> => {
    const requested = (rawTargetVersion ?? lastProbedVersion ?? '').trim().replace(/^v/i, '');
    if (!requested) {
      state = {
        ...state,
        phase: 'error',
        message: '请先执行一次「检查更新」确认新版本',
      };
      return { ...state };
    }

    state = {
      ...state,
      phase: 'checking',
      targetVersion: requested,
      downloadedBytes: 0,
      totalBytes: 0,
      message: `正在校验 v${requested} 热更新清单…`,
    };

    const inspected = await inspectVersion(requested);
    if (!inspected.probe.hotUpdateAvailable || !inspected.verified || !inspected.plan) {
      state = {
        ...state,
        phase: 'error',
        message: inspected.probe.hotUpdateReason ?? '当前版本不支持热更新，请前往发布页下载安装包',
      };
      return { ...state };
    }

    const { manifest } = inspected.verified;
    const plan = inspected.plan;
    const releaseTag = `v${manifest.version}`;
    const totalBytes = Math.max(1, plan.downloadBytes);
    state = {
      ...state,
      phase: 'downloading',
      targetVersion: manifest.version,
      downloadedBytes: 0,
      totalBytes,
      message: '正在下载热更新代码与补充资源…',
    };

    const downloads: Array<{ label: string; tag: string; file: string; sha256: string; size: number }> = [
      {
        label: 'code',
        tag: releaseTag,
        file: plan.codeBundle.file,
        sha256: plan.codeBundle.sha256,
        size: plan.codeBundle.size,
      },
      ...plan.requiredPacks.map((p) => ({
        label: p.key,
        tag: p.releaseTag,
        file: p.meta.file,
        sha256: p.meta.sha256,
        size: p.meta.size,
      })),
    ];

    const downloadedPacks: Array<{ file: string; buffer: Buffer }> = [];
    for (const item of downloads) {
      const url = buildReleaseDownloadUrl(item.tag, item.file);
      const packRes = await fetchWithMirrorFallback(url, PACK_TIMEOUT_MS, (delta) => {
        const next = Math.max(0, Math.min(totalBytes, state.downloadedBytes + delta));
        state = { ...state, downloadedBytes: next };
      });
      if (!packRes.ok) {
        state = {
          ...state,
          phase: 'error',
          message: `下载 ${item.file} 失败：${packRes.message}`,
        };
        return { ...state };
      }
      state = {
        ...state,
        phase: 'verifying',
        message: `正在校验 ${item.file} 完整性…`,
      };
      if (sha256Buffer(packRes.data) !== item.sha256) {
        state = {
          ...state,
          phase: 'error',
          message: `${item.file} 哈希校验未通过，已中止安装`,
        };
        return { ...state };
      }
      downloadedPacks.push({ file: item.file, buffer: packRes.data });
      state = { ...state, phase: 'downloading' };
    }

    const stagingDir = join(hotRoot, 'staging', `v${manifest.version}-${process.pid}-${Date.now()}`);
    const writtenPaths = new Set<string>();
    try {
      state = { ...state, phase: 'extracting', downloadedBytes: totalBytes, message: '正在解压并验证文件清单…' };
      mkdirSync(stagingDir, { recursive: true });
      for (const pack of downloadedPacks) {
        const extracted = unpackMpack(pack.buffer);
        for (const [relPath, fileBytes] of extracted) {
          const manifestEntry = manifest.files[relPath];
          if (manifestEntry && sha256Buffer(fileBytes) !== manifestEntry.sha256) {
            throw new Error(`file digest mismatch for ${relPath}`);
          }
          const outPath = join(stagingDir, relPath);
          mkdirSync(dirname(outPath), { recursive: true });
          writeFileSync(outPath, fileBytes);
          writtenPaths.add(relPath);
        }
      }

      // 跨多次热更新时，未变动的旧资源若仅存在于上一版热更目录而不在 app.asar，须同步继承到新版本目录。
      if (options.activeOverlayVersion) {
        const prevOverlayDir = overlayVersionDir(hotRoot, options.activeOverlayVersion);
        for (const relPath of plan.unchangedFiles) {
          if (writtenPaths.has(relPath)) continue;
          const prevFile = join(prevOverlayDir, relPath);
          if (!existsSync(prevFile)) continue;
          const expectedHash = manifest.files[relPath]?.sha256;
          if (expectedHash && sha256File(prevFile) !== expectedHash) {
            throw new Error(`inherited overlay file corrupted: ${relPath}`);
          }
          const outPath = join(stagingDir, relPath);
          mkdirSync(dirname(outPath), { recursive: true });
          copyFileSync(prevFile, outPath);
          writtenPaths.add(relPath);
        }
      }

      if (!existsSync(join(stagingDir, 'lib', 'app-core.js'))) {
        throw new Error('热更新包缺少 lib/app-core.js 入口文件');
      }

      const targetDir = overlayVersionDir(hotRoot, manifest.version);
      mkdirSync(dirname(targetDir), { recursive: true });
      if (existsSync(targetDir)) {
        rmSync(targetDir, { recursive: true, force: true });
      }
      renameSync(stagingDir, targetDir);
      activateStagedOverlay({ hotRoot, version: manifest.version });

      state = {
        ...state,
        phase: 'ready',
        targetVersion: manifest.version,
        readyVersion: manifest.version,
        downloadedBytes: totalBytes,
        totalBytes,
        message: `v${manifest.version} 已就绪，重启后立即生效`,
        canRestart: true,
      };
      options.log?.(`[hot-update] staged v${manifest.version} successfully (${totalBytes} bytes)`);
      return { ...state };
    } catch (error) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        /* 清理暂存目录失败不影响错误返回 */
      }
      state = {
        ...state,
        phase: 'error',
        message: `热更新安装失败：${error instanceof Error ? error.message : String(error)}`,
      };
      return { ...state };
    }
  };

  return {
    async probeVersion(version: string): Promise<HotUpdateProbeResult> {
      const inspected = await inspectVersion(version);
      return inspected.probe;
    },
    async applyUpdate(version?: string): Promise<HotUpdateStatus> {
      if (inFlightApply) return inFlightApply;
      inFlightApply = runApply(version).finally(() => {
        inFlightApply = null;
      });
      return inFlightApply;
    },
    status(): HotUpdateStatus {
      return { ...state };
    },
    restart(): boolean {
      if (!options.onRestart) return false;
      options.log?.('[hot-update] restarting application to apply staged overlay');
      options.onRestart();
      return true;
    },
  };
}
