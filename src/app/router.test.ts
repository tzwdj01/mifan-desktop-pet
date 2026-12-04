import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import type { RegisteredRoute } from '../standalone/context.ts';
import { createRequestSecurity } from '../standalone/request-security.ts';
import { MAX_REQUEST_BYTES, MAX_SETTINGS_BYTES } from '../standalone/request-body.ts';
import { startRouter } from './router.ts';

async function start(
  routes: RegisteredRoute[] = [],
  log: (message: string) => void = () => {},
  chatPanelScript?: () => string | undefined,
) {
  const security = createRequestSecurity();
  const server = await startRouter(routes, {
    security,
    log,
    status: (port) => ({ audit: true, port }),
    landingPage: () => '<html>local app</html>',
    ...(chatPanelScript ? { chatPanelScript } : {}),
  });
  return { ...server, security, base: `http://127.0.0.1:${server.port}` };
}

test('app rejects untrusted file origins and hosts while authenticated desktop calls still work', async () => {
  let calls = 0;
  const server = await start([
    {
      kind: 'prefix',
      path: '/dsh-pet-7340',
      handler: async (req, res) => {
        calls++;
        let body = '';
        await new Promise<void>((resolve, reject) => {
          req.on('data', (chunk: Buffer) => {
            body += String(chunk);
          });
          req.on('end', () => resolve());
          req.on('error', reject);
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ body }));
      },
    },
  ]);
  try {
    const path = server.base + '/dsh-pet-7340/chat';
    const token = { 'X-DSH-Pet-Token': server.security.token };
    const blockedHeaders: Array<Record<string, string>> = [
      { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' },
      { ...token, Origin: 'https://evil.test' },
    ];
    for (const method of ['GET', 'POST']) {
      for (const headers of blockedHeaders) {
        const response = await fetch(path, { method, headers });
        assert.equal(response.status, 403);
        assert.equal(response.headers.get('access-control-allow-origin'), null);
        await response.text();
      }
    }
    const wrongHost = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(path, { headers: { ...token, Origin: 'null', Host: 'evil.test' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(wrongHost, 403);
    assert.equal(calls, 0);
    const response = await fetch(path, {
      method: 'POST',
      headers: { ...token, Origin: 'null', 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
      body: '{"dummy":true}',
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await response.json(), { body: '{"dummy":true}' });
    assert.equal(calls, 1);
    const media = await fetch(server.base + '/dsh-pet-7340/thumb/main/test.webm', {
      headers: { ...token, 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(media.status, 200);
    await media.text();
    assert.equal(calls, 2);
    // 文件来源例外不适用于 AI 设置端点；但允许已鉴权的桌面渲染端调用 check-update。
    assert.equal(
      (await fetch(server.base + '/standalone-ai/settings', { headers: { ...token, Origin: 'null' } })).status,
      403,
    );
    const updateForbidden = await fetch(server.base + '/standalone-ai/check-update', {
      headers: { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(updateForbidden.status, 403);
    await updateForbidden.text();
    for (const encoded of ['%63hat', 'ch%61t']) {
      assert.equal((await fetch(server.base + '/dsh-pet-7340/' + encoded)).status, 403);
    }
    assert.equal(calls, 2);
  } finally {
    await server.close();
  }
});

test('invalid URL and percent encodings return 400 and leave the app service available', async () => {
  const server = await start();
  try {
    const malformed = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: server.port, path: '//[' }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(malformed, 400);
    assert.equal(
      (await fetch(server.base + '/dsh-pet-7340/%ZZ', { headers: { 'X-DSH-Pet-Token': server.security.token } }))
        .status,
      400,
    );
    const health = await fetch(server.base + '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { audit: true, port: server.port });
    assert.equal(await (await fetch(server.base)).text(), '<html>local app</html>');
    const shell = await fetch(server.base + '/standalone-ai/');
    assert.equal(shell.status, 200);
    assert.ok(!(await shell.text()).includes(server.security.token));
  } finally {
    await server.close();
  }
});

test('app caps request bodies before plugins/settings and catches synchronous and async handler failures', async () => {
  let calls = 0;
  const logs: string[] = [];
  const server = await start(
    [
      {
        kind: 'prefix',
        path: '/dsh-pet-7340',
        handler: (req) => {
          calls++;
          if (req.url?.endsWith('/async')) return Promise.reject(new Error('PRIVATE_SENTINEL'));
          throw new Error('PRIVATE_SENTINEL');
        },
      },
    ],
    (message) => logs.push(message),
  );
  try {
    const headers = { 'X-DSH-Pet-Token': server.security.token };
    for (const [path, bytes] of [
      ['/dsh-pet-7340/config', MAX_REQUEST_BYTES],
      ['/standalone-ai/settings', MAX_SETTINGS_BYTES],
    ] as const) {
      const response = await fetch(server.base + path, { method: 'POST', headers, body: 'x'.repeat(bytes + 1) });
      assert.equal(response.status, 413);
      await response.text();
    }
    assert.equal(calls, 0);
    for (const path of ['/sync', '/async']) {
      const response = await fetch(server.base + '/dsh-pet-7340' + path, { headers });
      assert.equal(response.status, 500);
      assert.ok(!(await response.text()).includes('PRIVATE_SENTINEL'));
    }
    assert.equal(calls, 2);
    assert.equal(logs.length, 2);
    assert.ok(!logs.join('').includes('PRIVATE_SENTINEL'));
    assert.equal((await fetch(server.base + '/health')).status, 200);
  } finally {
    await server.close();
  }
});

test('设置页对话面板脚本：有产物时由 app 路由提供 → 200 且类型与内容正确', async () => {
  const script = 'window.__CHAT_PANEL__ = 1;';
  const server = await start(
    [],
    () => {},
    () => script,
  );
  try {
    const response = await fetch(server.base + '/standalone-ai/chat-panel.js');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.equal(await response.text(), script);
  } finally {
    await server.close();
  }
});

test('设置页对话面板脚本：产物缺失时 → 404 并提示重新构建，而不是静默回空脚本', async () => {
  const server = await start(
    [],
    () => {},
    () => undefined,
  );
  try {
    const response = await fetch(server.base + '/standalone-ai/chat-panel.js');
    assert.equal(response.status, 404);
    assert.match(await response.text(), /重新构建/);
  } finally {
    await server.close();
  }
});

test('/standalone-ai/check-update：允许带令牌的 file 渲染端读取版本更新且透传 force 参数', async () => {
  const seenForce: boolean[] = [];
  const security = createRequestSecurity();
  const server = await startRouter([], {
    security,
    log: () => {},
    status: () => ({ ok: true }),
    landingPage: () => '<html>ok</html>',
    updateChecker: {
      async check(force = false) {
        seenForce.push(force);
        return {
          ok: true,
          currentVersion: '1.0.0',
          latestVersion: '1.1.0',
          hasUpdate: true,
          releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v1.1.0',
        };
      },
    },
  });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const res = await fetch(`${base}/standalone-ai/check-update?force=1`, {
      headers: {
        'X-DSH-Pet-Token': security.token,
        Origin: 'null',
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    const data = (await res.json()) as { ok: boolean; latestVersion: string; hasUpdate: boolean };
    assert.equal(data.ok, true);
    assert.equal(data.latestVersion, '1.1.0');
    assert.equal(data.hasUpdate, true);
    assert.deepEqual(seenForce, [true]);
  } finally {
    await server.close();
  }
});

test('/standalone-ai/check-update?cachedOnly=1 与 /standalone-ai/update-ignore 联动', async () => {
  const security = createRequestSecurity();
  let ignored: string | undefined;
  let remoteChecks = 0;
  const server = await startRouter([], {
    security,
    log: () => {},
    status: () => ({ ok: true }),
    landingPage: () => '<html>ok</html>',
    updateChecker: {
      async check() {
        remoteChecks += 1;
        return {
          ok: true,
          currentVersion: '1.1.0',
          latestVersion: '1.2.0',
          hasUpdate: true,
          releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v1.2.0',
          ...(ignored ? { ignoredVersion: ignored, ignored: ignored === '1.2.0' } : {}),
        };
      },
      status() {
        return {
          ok: true,
          currentVersion: '1.1.0',
          latestVersion: '1.2.0',
          hasUpdate: true,
          releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v1.2.0',
          lastCheckedAt: '2026-11-28T10:00:00.000Z',
          ...(ignored ? { ignoredVersion: ignored, ignored: ignored === '1.2.0' } : {}),
        };
      },
      ignoreVersion(ver: string) {
        ignored = ver.replace(/^v/i, '');
        return {
          ok: true,
          currentVersion: '1.1.0',
          latestVersion: '1.2.0',
          hasUpdate: true,
          releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v1.2.0',
          ignoredVersion: ignored,
          ignored: true,
        };
      },
    },
  });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const headers = {
      'X-DSH-Pet-Token': security.token,
      Origin: 'null',
      'Sec-Fetch-Site': 'cross-site',
    };
    const cachedRes = await fetch(`${base}/standalone-ai/check-update?cachedOnly=1`, { headers });
    assert.equal(cachedRes.status, 200);
    assert.equal(remoteChecks, 0);
    const cachedData = (await cachedRes.json()) as { lastCheckedAt?: string; ignored?: boolean };
    assert.equal(cachedData.lastCheckedAt, '2026-11-28T10:00:00.000Z');
    assert.equal(cachedData.ignored, undefined);

    const badIgnore = await fetch(`${base}/standalone-ai/update-ignore`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(badIgnore.status, 400);

    const ignoreRes = await fetch(`${base}/standalone-ai/update-ignore`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 'v1.2.0' }),
    });
    assert.equal(ignoreRes.status, 200);
    assert.equal(ignoreRes.headers.get('access-control-allow-origin'), '*');
    const ignoreData = (await ignoreRes.json()) as { ignoredVersion?: string; ignored?: boolean };
    assert.equal(ignoreData.ignoredVersion, '1.2.0');
    assert.equal(ignoreData.ignored, true);

    const checkAfter = await fetch(`${base}/standalone-ai/check-update`, { headers });
    const afterData = (await checkAfter.json()) as { ignored?: boolean };
    assert.equal(afterData.ignored, true);
  } finally {
    await server.close();
  }
});

test('hot-update routes attach probe info, enforce ready state before restart, and allow CORS', async () => {
  const security = createRequestSecurity();
  let restarted = false;
  let phase: 'idle' | 'ready' = 'idle';
  const server = await startRouter([], {
    security,
    log: () => {},
    status: () => ({ ok: true }),
    landingPage: () => '<html>ok</html>',
    currentVersion: '1.3.1',
    updateChecker: {
      async check() {
        return {
          ok: true,
          currentVersion: '1.3.1',
          latestVersion: '1.3.2',
          hasUpdate: true,
          releaseUrl: 'https://github.com/tzwdj01/mifan-desktop-pet/releases/tag/v1.3.2',
        };
      },
    },
    hotUpdate: {
      async probeVersion(version: string) {
        assert.equal(version, '1.3.2');
        return { hotUpdateAvailable: true, hotUpdateBytes: 245760 };
      },
      async applyUpdate(version?: string) {
        phase = 'ready';
        return {
          phase,
          targetVersion: version ?? '1.3.2',
          readyVersion: version ?? '1.3.2',
          downloadedBytes: 245760,
          totalBytes: 245760,
          bundledVersion: '1.3.1',
          activeOverlayVersion: null,
          canRestart: true,
        };
      },
      status() {
        return {
          phase,
          downloadedBytes: phase === 'ready' ? 245760 : 0,
          totalBytes: phase === 'ready' ? 245760 : 0,
          bundledVersion: '1.3.1',
          activeOverlayVersion: null,
          canRestart: phase === 'ready',
          ...(phase === 'ready' ? { readyVersion: '1.3.2' } : {}),
        };
      },
      restart() {
        restarted = true;
        return true;
      },
    },
  });

  try {
    const base = `http://127.0.0.1:${server.port}`;
    const headers = {
      'X-DSH-Pet-Token': security.token,
      Origin: 'null',
      'Sec-Fetch-Site': 'cross-site',
    };

    const checkRes = await fetch(`${base}/standalone-ai/check-update`, { headers });
    assert.equal(checkRes.status, 200);
    const checkData = (await checkRes.json()) as { hotUpdateAvailable?: boolean; hotUpdateBytes?: number };
    assert.equal(checkData.hotUpdateAvailable, true);
    assert.equal(checkData.hotUpdateBytes, 245760);

    // 尚未就绪前不允许重启（返回 409）
    const prematureRestart = await fetch(`${base}/standalone-ai/hot-update/restart`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(prematureRestart.status, 409);

    const applyRes = await fetch(`${base}/standalone-ai/hot-update/apply?wait=1`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 'v1.3.2' }),
    });
    assert.equal(applyRes.status, 200);
    assert.equal(applyRes.headers.get('access-control-allow-origin'), '*');
    const applyData = (await applyRes.json()) as { phase: string; canRestart: boolean; readyVersion?: string };
    assert.equal(applyData.phase, 'ready');
    assert.equal(applyData.canRestart, true);
    assert.equal(applyData.readyVersion, '1.3.2');

    const statusRes = await fetch(`${base}/standalone-ai/hot-update/status`, { headers });
    assert.equal(statusRes.status, 200);
    const statusData = (await statusRes.json()) as { phase: string; canRestart: boolean };
    assert.equal(statusData.phase, 'ready');
    assert.equal(statusData.canRestart, true);

    const restartRes = await fetch(`${base}/standalone-ai/hot-update/restart`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(restartRes.status, 200);
    const restartData = (await restartRes.json()) as { ok: boolean };
    assert.equal(restartData.ok, true);
    assert.equal(restarted, true);
  } finally {
    await server.close();
  }
});
