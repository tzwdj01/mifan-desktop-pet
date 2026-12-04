/**
 * 热更新清单解析、Ed25519 验签/签名、镜像前缀规则与差量计算单元测试。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { describe, test } from 'node:test';
import {
  applyMirrorPrefix,
  buildReleaseDownloadUrl,
  isValidMirrorUrl,
  normalizeMirrorUrl,
  parseHotUpdateManifest,
  planHotUpdateDelta,
  signManifestBytes,
  verifyManifestSignature,
  type HotUpdateManifest,
} from './manifest.ts';
import { sha256Buffer } from './pack.ts';

function sampleManifest(overrides?: Partial<HotUpdateManifest>): HotUpdateManifest {
  const codeHash = sha256Buffer(Buffer.from('code'));
  const sameHash = sha256Buffer(Buffer.from('same-webm'));
  const changedHash = sha256Buffer(Buffer.from('new-meme'));
  return {
    schemaVersion: 1,
    version: '1.3.2',
    publishedAt: '2026-12-04T00:00:00.000Z',
    minElectronVersion: '43.3.0',
    requiresFullInstaller: false,
    codeBundle: {
      releaseTag: 'v1.3.2',
      file: 'mifan-code-v1.3.2.mpack',
      sha256: sha256Buffer(Buffer.from('code-archive')),
      size: 1024,
    },
    packs: {
      webm: {
        releaseTag: 'v1.3.2',
        file: 'mifan-pack-webm-v1.3.2.mpack',
        sha256: sha256Buffer(Buffer.from('webm-archive')),
        size: 8000,
      },
      memes: {
        releaseTag: 'v1.3.2',
        file: 'mifan-pack-memes-v1.3.2.mpack',
        sha256: sha256Buffer(Buffer.from('memes-archive')),
        size: 2048,
      },
    },
    files: {
      'lib/app-core.js': { sha256: codeHash, size: 4, pack: 'code' },
      'assets/webm/walk.webm': { sha256: sameHash, size: 9, pack: 'webm' },
      'assets/memes/new.png': { sha256: changedHash, size: 8, pack: 'memes' },
    },
    ...overrides,
  };
}

describe('hot-update/manifest', () => {
  test('Ed25519 签名与离线验签（篡改内容/错公钥/未配置均严格拒绝）', () => {
    const keys = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const other = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const raw = Buffer.from(JSON.stringify(sampleManifest()), 'utf8');
    const sig = signManifestBytes(raw, keys.privateKey);
    assert.equal(verifyManifestSignature(raw, sig, keys.publicKey), true);

    const tampered = Buffer.from(raw.toString('utf8').replace('1.3.2', '1.3.9'), 'utf8');
    assert.equal(verifyManifestSignature(tampered, sig, keys.publicKey), false);
    assert.equal(verifyManifestSignature(raw, sig, other.publicKey), false);
    assert.equal(verifyManifestSignature(raw, sig, ''), false);
  });

  test('parseHotUpdateManifest 拒绝危险路径与畸形元数据', () => {
    const valid = sampleManifest();
    assert.ok(parseHotUpdateManifest(JSON.stringify(valid)));

    const badPath = sampleManifest({
      files: { '../evil.js': { sha256: sha256Buffer(Buffer.from('x')), size: 1 } },
    });
    assert.equal(parseHotUpdateManifest(JSON.stringify(badPath)), null);

    const badArchive = sampleManifest({
      codeBundle: { file: '../escape.mpack', sha256: sha256Buffer(Buffer.from('x')), size: 10 },
    });
    assert.equal(parseHotUpdateManifest(JSON.stringify(badArchive)), null);
  });

  test('镜像 URL 校验、规范化与安全作用域限制', () => {
    assert.equal(isValidMirrorUrl(''), true);
    assert.equal(isValidMirrorUrl('https://example.com/proxy/'), true);
    assert.equal(isValidMirrorUrl('http://example.com/proxy/'), false);
    assert.equal(isValidMirrorUrl('https://user:pass@example.com/'), false);
    assert.equal(isValidMirrorUrl('https://example.com/?q=1'), false);

    assert.equal(normalizeMirrorUrl('  https://example.com/gh///  '), 'https://example.com/gh');
    const releaseUrl = buildReleaseDownloadUrl('1.3.2', 'hot-manifest.json');
    assert.equal(
      applyMirrorPrefix(releaseUrl, { enabled: true, url: 'https://example.com/gh/' }),
      `https://example.com/gh/${releaseUrl}`,
    );
    assert.equal(applyMirrorPrefix(releaseUrl, { enabled: false, url: 'https://example.com/gh/' }), releaseUrl);
    // 非官方仓库 Release 地址绝不套用镜像前缀
    assert.equal(
      applyMirrorPrefix('https://example.org/other.zip', { enabled: true, url: 'https://example.com/gh/' }),
      'https://example.org/other.zip',
    );
  });

  test('planHotUpdateDelta 精确跳过哈希未变的资源包，仅下载必要差量', () => {
    const manifest = sampleManifest();
    const sameWebmHash = manifest.files['assets/webm/walk.webm'].sha256;
    const plan = planHotUpdateDelta({
      manifest,
      electronVersion: '43.3.0',
      localFileHash: (rel) => (rel === 'assets/webm/walk.webm' ? sameWebmHash : null),
    });
    assert.equal(plan.eligible, true);
    assert.deepEqual(
      plan.requiredPacks.map((p) => p.key),
      ['memes'],
    );
    assert.equal(plan.downloadBytes, 1024 + 2048);
    assert.deepEqual(plan.unchangedFiles, ['assets/webm/walk.webm']);

    const fullReq = planHotUpdateDelta({
      manifest: sampleManifest({ requiresFullInstaller: true }),
      electronVersion: '43.3.0',
      localFileHash: () => null,
    });
    assert.equal(fullReq.eligible, false);
    assert.equal(fullReq.reason, 'requires-full-installer');

    const oldElectron = planHotUpdateDelta({
      manifest: sampleManifest({ minElectronVersion: '44.0.0' }),
      electronVersion: '43.3.0',
      localFileHash: () => null,
    });
    assert.equal(oldElectron.eligible, false);
    assert.equal(oldElectron.reason, 'electron-upgrade');
  });
});
