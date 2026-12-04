/**
 * 热更新清单（hot-manifest.json）解析、Ed25519 验签/签名、镜像 URL 规范化与增量计划计算。
 * @module dsh-pet/src/host/hot-update/manifest
 */
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { compareSemver, GITHUB_OWNER, GITHUB_REPO } from '../update-check.ts';
import { isSafePackPath } from './pack.ts';
import { HOT_UPDATE_PUBLIC_KEY_PEM, isConfiguredPublicKey } from './public-key.ts';

export const HOT_MANIFEST_FILE = 'hot-manifest.json';
export const HOT_MANIFEST_SIG_FILE = 'hot-manifest.json.sig';
export const MAX_MIRROR_URL_LENGTH = 256;

export interface HotUpdatePackMeta {
  releaseTag?: string;
  file: string;
  sha256: string;
  size: number;
}

export interface HotUpdateFileMeta {
  sha256: string;
  size: number;
  pack?: string;
}

export interface HotUpdateManifest {
  schemaVersion: 1;
  version: string;
  publishedAt: string;
  minElectronVersion: string;
  requiresFullInstaller: boolean;
  releaseNotes?: string;
  codeBundle: HotUpdatePackMeta;
  packs: Record<string, HotUpdatePackMeta>;
  files: Record<string, HotUpdateFileMeta>;
}

export interface MirrorConfig {
  enabled?: boolean;
  url?: string;
}

export interface HotUpdateDeltaPlan {
  eligible: boolean;
  reason?: 'requires-full-installer' | 'electron-upgrade' | 'missing-asset-pack';
  codeBundle: HotUpdatePackMeta;
  requiredPacks: Array<{ key: string; meta: HotUpdatePackMeta; releaseTag: string }>;
  missingFiles: string[];
  unchangedFiles: string[];
  downloadBytes: number;
}

const SHA256_RE = /^[0-9a-f]{64}$/;

function isSafeArchiveName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 160 &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('..')
  );
}

function parsePackMeta(raw: unknown): HotUpdatePackMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isSafeArchiveName(r.file)) return null;
  if (typeof r.sha256 !== 'string' || !SHA256_RE.test(r.sha256)) return null;
  if (typeof r.size !== 'number' || !Number.isInteger(r.size) || r.size < 0) return null;
  const out: HotUpdatePackMeta = { file: r.file, sha256: r.sha256, size: r.size };
  if (typeof r.releaseTag === 'string' && r.releaseTag.trim()) {
    out.releaseTag = r.releaseTag.trim();
  }
  return out;
}

/** 解析并严格校验热更新清单 JSON。不合法或含危险路径时返回 null。 */
export function parseHotUpdateManifest(raw: Buffer | string): HotUpdateManifest | null {
  let obj: unknown;
  try {
    obj = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const r = obj as Record<string, unknown>;
  if (r.schemaVersion !== 1) return null;
  if (typeof r.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(r.version.trim())) return null;
  if (typeof r.publishedAt !== 'string' || !r.publishedAt.trim()) return null;
  if (typeof r.minElectronVersion !== 'string' || !r.minElectronVersion.trim()) return null;
  if (typeof r.requiresFullInstaller !== 'boolean') return null;
  const codeBundle = parsePackMeta(r.codeBundle);
  if (!codeBundle) return null;

  const packs: Record<string, HotUpdatePackMeta> = {};
  if (r.packs !== undefined) {
    if (!r.packs || typeof r.packs !== 'object' || Array.isArray(r.packs)) return null;
    for (const [k, v] of Object.entries(r.packs as Record<string, unknown>)) {
      if (!k || k.length > 64) return null;
      const meta = parsePackMeta(v);
      if (!meta) return null;
      packs[k] = meta;
    }
  }

  if (!r.files || typeof r.files !== 'object' || Array.isArray(r.files)) return null;
  const files: Record<string, HotUpdateFileMeta> = {};
  for (const [rel, v] of Object.entries(r.files as Record<string, unknown>)) {
    if (!isSafePackPath(rel) || !v || typeof v !== 'object' || Array.isArray(v)) return null;
    const rec = v as Record<string, unknown>;
    if (typeof rec.sha256 !== 'string' || !SHA256_RE.test(rec.sha256)) return null;
    if (typeof rec.size !== 'number' || !Number.isInteger(rec.size) || rec.size < 0) return null;
    const entry: HotUpdateFileMeta = { sha256: rec.sha256, size: rec.size };
    if (rec.pack !== undefined) {
      if (typeof rec.pack !== 'string' || !rec.pack) return null;
      entry.pack = rec.pack;
    }
    files[rel] = entry;
  }

  return {
    schemaVersion: 1,
    version: r.version.trim(),
    publishedAt: r.publishedAt.trim(),
    minElectronVersion: r.minElectronVersion.trim(),
    requiresFullInstaller: r.requiresFullInstaller,
    ...(typeof r.releaseNotes === 'string' && r.releaseNotes.trim() ? { releaseNotes: r.releaseNotes.trim() } : {}),
    codeBundle,
    packs,
    files,
  };
}

/** 用 Ed25519 公钥对清单原始字节做离线验签；公钥未配置或签名无效时严格返回 false。 */
export function verifyManifestSignature(
  rawManifestBytes: Buffer,
  signatureBase64: string,
  publicKeyPem: string = HOT_UPDATE_PUBLIC_KEY_PEM,
): boolean {
  if (!isConfiguredPublicKey(publicKeyPem)) return false;
  const trimmed = signatureBase64.trim();
  if (!trimmed) return false;
  try {
    const keyObj = createPublicKey(publicKeyPem);
    if (keyObj.asymmetricKeyType !== 'ed25519') return false;
    const sigBuf = Buffer.from(trimmed, 'base64');
    if (sigBuf.length !== 64) return false;
    return cryptoVerify(null, rawManifestBytes, keyObj, sigBuf);
  } catch {
    return false;
  }
}

/** 使用 Ed25519 私钥对清单原始字节签名，返回 Base64 字符串。 */
export function signManifestBytes(rawManifestBytes: Buffer, privateKeyPem: string): string {
  const keyObj = createPrivateKey(privateKeyPem);
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error('hot-update signing key must be Ed25519');
  }
  return cryptoSign(null, rawManifestBytes, keyObj).toString('base64');
}

/** 校验镜像加速前缀 URL：仅允许空串或无凭证/无查询串的 HTTPS 前缀。 */
export function isValidMirrorUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed === '') return true;
  if (trimmed.length > MAX_MIRROR_URL_LENGTH) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.search !== '' || parsed.hash !== '') return false;
    return true;
  } catch {
    return false;
  }
}

/** 规范化镜像加速前缀：合法时去掉末尾斜杠，否则返回空串。 */
export function normalizeMirrorUrl(raw: unknown): string {
  if (!isValidMirrorUrl(raw) || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

/** 拼接官方 GitHub Release 附件直链（不经过 api.github.com，避免匿名限流）。 */
export function buildReleaseDownloadUrl(tag: string, fileName: string): string {
  const normalizedTag = tag.startsWith('v') ? tag : `v${tag}`;
  return `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/${encodeURIComponent(normalizedTag)}/${encodeURIComponent(fileName)}`;
}

/** 仅当开启镜像加速且地址属于官方仓库 Releases 下载域时拼接加速前缀。 */
export function applyMirrorPrefix(githubUrl: string, mirror?: MirrorConfig): string {
  const prefix = mirror?.enabled === true ? normalizeMirrorUrl(mirror.url) : '';
  if (!prefix) return githubUrl;
  const allowedPrefix = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/`;
  if (!githubUrl.startsWith(allowedPrefix)) return githubUrl;
  return `${prefix}/${githubUrl}`;
}

function isCodePackPath(relPath: string): boolean {
  return relPath === 'package.json' || relPath.startsWith('lib/') || relPath.startsWith('runtime/electron-helper/');
}

/** 基于当前运行时版本与本地文件哈希，计算此次更新是否允许热更及精确差量下载列表。 */
export function planHotUpdateDelta(options: {
  manifest: HotUpdateManifest;
  electronVersion: string;
  localFileHash: (relPath: string) => string | null;
}): HotUpdateDeltaPlan {
  const { manifest, electronVersion, localFileHash } = options;
  if (manifest.requiresFullInstaller) {
    return {
      eligible: false,
      reason: 'requires-full-installer',
      codeBundle: manifest.codeBundle,
      requiredPacks: [],
      missingFiles: [],
      unchangedFiles: [],
      downloadBytes: 0,
    };
  }
  if (compareSemver(electronVersion, manifest.minElectronVersion) < 0) {
    return {
      eligible: false,
      reason: 'electron-upgrade',
      codeBundle: manifest.codeBundle,
      requiredPacks: [],
      missingFiles: [],
      unchangedFiles: [],
      downloadBytes: 0,
    };
  }

  const missingFiles: string[] = [];
  const unchangedFiles: string[] = [];
  const neededPackKeys = new Set<string>();

  for (const [relPath, entry] of Object.entries(manifest.files)) {
    const localHash = localFileHash(relPath);
    if (localHash === entry.sha256) {
      unchangedFiles.push(relPath);
      continue;
    }
    missingFiles.push(relPath);
    if (isCodePackPath(relPath) || entry.pack === 'code') {
      continue;
    }
    if (!entry.pack || !manifest.packs[entry.pack]) {
      return {
        eligible: false,
        reason: 'missing-asset-pack',
        codeBundle: manifest.codeBundle,
        requiredPacks: [],
        missingFiles,
        unchangedFiles,
        downloadBytes: 0,
      };
    }
    neededPackKeys.add(entry.pack);
  }

  const requiredPacks: Array<{ key: string; meta: HotUpdatePackMeta; releaseTag: string }> = [];
  let downloadBytes = manifest.codeBundle.size;
  for (const key of neededPackKeys) {
    const meta = manifest.packs[key];
    downloadBytes += meta.size;
    requiredPacks.push({
      key,
      meta,
      releaseTag: meta.releaseTag || `v${manifest.version}`,
    });
  }

  return {
    eligible: true,
    codeBundle: manifest.codeBundle,
    requiredPacks,
    missingFiles,
    unchangedFiles,
    downloadBytes,
  };
}
