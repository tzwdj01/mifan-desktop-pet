/**
 * 热更新管理器端到端单测（使用本地签名与模拟 fetch，不发起任何真实外网请求）：
 * 验证 probe -> 镜像验签失败自动回退 GitHub 直连 -> 增量打包解压 -> 跨版继承未变动覆盖文件 -> restart 激活。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { createHotUpdateManager } from './manager.ts';
import { signManifestBytes, type HotUpdateManifest } from './manifest.ts';
import { createMpack, sha256Buffer } from './pack.ts';
import {
  activateStagedOverlay,
  hotUpdateRoot,
  markBootHealthy,
  overlayVersionDir,
  readHotUpdateState,
} from './state.ts';

describe('hot-update/manager', () => {
  test('完整增量热更新、镜像篡改回退直连与跨版本文件继承', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mifan-hot-mgr-'));
    try {
      const dshHome = join(dir, 'dsh');
      const bundledRoot = join(dir, 'bundled');
      const unchangedAsset = Buffer.from('unchanged-webm-bytes');
      const overlayOnlyAsset = Buffer.from('from-132-overlay-only');
      mkdirSync(join(bundledRoot, 'lib'), { recursive: true });
      mkdirSync(join(bundledRoot, 'assets', 'webm'), { recursive: true });
      writeFileSync(join(bundledRoot, 'lib', 'app-core.js'), '// bundled 1.3.1', 'utf8');
      writeFileSync(join(bundledRoot, 'assets', 'webm', 'keep.webm'), unchangedAsset);

      // 预先布置 1.3.2 激活版，含一个仅在 1.3.2 覆盖层出现过的新贴图
      const hotRoot = hotUpdateRoot(dshHome);
      const dir132 = overlayVersionDir(hotRoot, '1.3.2');
      mkdirSync(join(dir132, 'lib'), { recursive: true });
      mkdirSync(join(dir132, 'assets', 'memes'), { recursive: true });
      writeFileSync(join(dir132, 'lib', 'app-core.js'), '// overlay 1.3.2', 'utf8');
      writeFileSync(join(dir132, 'assets', 'memes', 'prev.png'), overlayOnlyAsset);
      activateStagedOverlay({ hotRoot, version: '1.3.2' });
      markBootHealthy({ hotRoot, version: '1.3.2', bundledVersion: '1.3.1' });

      const keys = generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });

      const codeAppCore = Buffer.from('export async function bootApp() { return "1.3.3"; }', 'utf8');
      const pkgJson = Buffer.from(JSON.stringify({ version: '1.3.3' }), 'utf8');
      const newMeme = Buffer.from('brand-new-meme-133', 'utf8');

      const codePack = createMpack([
        { path: 'package.json', data: pkgJson },
        { path: 'lib/app-core.js', data: codeAppCore },
      ]);
      const webmPack = createMpack([{ path: 'assets/webm/keep.webm', data: unchangedAsset }]);
      const memesPack = createMpack([
        { path: 'assets/memes/prev.png', data: overlayOnlyAsset },
        { path: 'assets/memes/new133.png', data: newMeme },
      ]);

      const manifest: HotUpdateManifest = {
        schemaVersion: 1,
        version: '1.3.3',
        publishedAt: '2026-12-04T00:00:00.000Z',
        minElectronVersion: '43.3.0',
        requiresFullInstaller: false,
        codeBundle: {
          releaseTag: 'v1.3.3',
          file: 'mifan-code-v1.3.3.mpack',
          sha256: sha256Buffer(codePack),
          size: codePack.length,
        },
        packs: {
          webm: {
            releaseTag: 'v1.3.3',
            file: 'mifan-pack-webm-v1.3.3.mpack',
            sha256: sha256Buffer(webmPack),
            size: webmPack.length,
          },
          memes: {
            releaseTag: 'v1.3.3',
            file: 'mifan-pack-memes-v1.3.3.mpack',
            sha256: sha256Buffer(memesPack),
            size: memesPack.length,
          },
        },
        files: {
          'package.json': { sha256: sha256Buffer(pkgJson), size: pkgJson.length, pack: 'code' },
          'lib/app-core.js': { sha256: sha256Buffer(codeAppCore), size: codeAppCore.length, pack: 'code' },
          'assets/webm/keep.webm': { sha256: sha256Buffer(unchangedAsset), size: unchangedAsset.length, pack: 'webm' },
          'assets/memes/prev.png': {
            sha256: sha256Buffer(overlayOnlyAsset),
            size: overlayOnlyAsset.length,
            pack: 'memes',
          },
          'assets/memes/new133.png': { sha256: sha256Buffer(newMeme), size: newMeme.length, pack: 'memes' },
        },
      };

      const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
      const sigBytes = Buffer.from(signManifestBytes(manifestBytes, keys.privateKey), 'utf8');

      // 情形 A：只有 assets/memes 含新图，但 prev.png 在 1.3.2 覆盖层已有且未变。
      // 测试把 prev.png 放到一个独立 unchangedPack 模拟「整个 pack 未被下载仍继承」
      const fetchedUrls: string[] = [];
      let restarted = false;

      // 让 keep.webm 与 prev.png 在不同 pack（prev.png 归属 extra pack）从而验证 extra pack 不下载却继承！
      manifest.packs.extra = {
        releaseTag: 'v1.3.3',
        file: 'mifan-pack-extra-v1.3.3.mpack',
        sha256: sha256Buffer(Buffer.from('unused')),
        size: 99999,
      };
      manifest.files['assets/memes/prev.png'] = {
        sha256: sha256Buffer(overlayOnlyAsset),
        size: overlayOnlyAsset.length,
        pack: 'extra',
      };
      const manifest2Bytes = Buffer.from(JSON.stringify(manifest), 'utf8');
      const sig2Bytes = Buffer.from(signManifestBytes(manifest2Bytes, keys.privateKey), 'utf8');

      const fetchMock = (async (input: string | URL | Request): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        fetchedUrls.push(url);
        // 模拟镜像节点返回被篡改的 manifest，客户端应自动回退直连并通过验签
        if (url.startsWith('https://example.com/mirror/') && url.endsWith('hot-manifest.json')) {
          return new Response(Buffer.from('{"tampered":true}'), { status: 200 });
        }
        if (url.startsWith('https://example.com/mirror/')) {
          // 其他镜像包直接模拟超时/502 触发直连回退
          return new Response('bad gateway', { status: 502 });
        }
        if (url.endsWith('/hot-manifest.json')) {
          return new Response(new Uint8Array(manifest2Bytes), { status: 200 });
        }
        if (url.endsWith('/hot-manifest.json.sig')) {
          return new Response(new Uint8Array(sig2Bytes), { status: 200 });
        }
        if (url.endsWith('/mifan-code-v1.3.3.mpack')) {
          return new Response(new Uint8Array(codePack), { status: 200 });
        }
        if (url.endsWith('/mifan-pack-memes-v1.3.3.mpack')) {
          return new Response(new Uint8Array(memesPack), { status: 200 });
        }
        return new Response('unexpected url: ' + url, { status: 404 });
      }) as typeof fetch;

      // 让 memesPack 只含 new133.png，避免与 extra pack 混在一起
      const slimMemesPack = createMpack([{ path: 'assets/memes/new133.png', data: newMeme }]);
      manifest.packs.memes = {
        releaseTag: 'v1.3.3',
        file: 'mifan-pack-memes-v1.3.3.mpack',
        sha256: sha256Buffer(slimMemesPack),
        size: slimMemesPack.length,
      };
      const finalManifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
      const finalSigBytes = Buffer.from(signManifestBytes(finalManifestBytes, keys.privateKey), 'utf8');

      const fetchFinal = (async (input: string | URL | Request): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/hot-manifest.json') && !url.startsWith('https://example.com/mirror/')) {
          fetchedUrls.push(url);
          return new Response(new Uint8Array(finalManifestBytes), { status: 200 });
        }
        if (url.endsWith('/hot-manifest.json.sig') && !url.startsWith('https://example.com/mirror/')) {
          fetchedUrls.push(url);
          return new Response(new Uint8Array(finalSigBytes), { status: 200 });
        }
        if (url.endsWith('/mifan-pack-memes-v1.3.3.mpack') && !url.startsWith('https://example.com/mirror/')) {
          fetchedUrls.push(url);
          return new Response(new Uint8Array(slimMemesPack), { status: 200 });
        }
        return fetchMock(input);
      }) as typeof fetch;

      assert.ok(sigBytes.length > 0);
      const mgr = createHotUpdateManager({
        dshHome,
        bundledRoot,
        bundledVersion: '1.3.1',
        activeOverlayVersion: '1.3.2',
        electronVersion: '43.3.0',
        getMirrorConfig: () => ({ enabled: true, url: 'https://example.com/mirror/' }),
        publicKeyPem: keys.publicKey,
        fetchImpl: fetchFinal,
        onRestart: () => {
          restarted = true;
        },
      });

      const probe = await mgr.probeVersion('1.3.3');
      assert.equal(probe.hotUpdateAvailable, true);
      assert.equal(probe.hotUpdateBytes, codePack.length + slimMemesPack.length);

      const finalStatus = await mgr.applyUpdate('1.3.3');
      assert.equal(finalStatus.phase, 'ready');
      assert.equal(finalStatus.readyVersion, '1.3.3');
      assert.equal(finalStatus.canRestart, true);

      // 验证 webm 与 extra 两个未改动 pack 均未请求下载
      assert.equal(
        fetchedUrls.some((u) => u.includes('mifan-pack-webm') || u.includes('mifan-pack-extra')),
        false,
      );

      // 验证 1.3.3 目录同时包含新文件与从 1.3.2 继承的 prev.png
      const dir133 = overlayVersionDir(hotRoot, '1.3.3');
      assert.equal(existsSync(join(dir133, 'lib', 'app-core.js')), true);
      assert.equal(readFileSync(join(dir133, 'assets', 'memes', 'new133.png')).equals(newMeme), true);
      assert.equal(readFileSync(join(dir133, 'assets', 'memes', 'prev.png')).equals(overlayOnlyAsset), true);

      const diskState = readHotUpdateState(hotRoot);
      assert.equal(diskState.activeVersion, '1.3.3');
      assert.equal(diskState.previousVersion, '1.3.2');
      assert.equal(diskState.pendingVersion, '1.3.3');

      assert.equal(mgr.restart(), true);
      assert.equal(restarted, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
