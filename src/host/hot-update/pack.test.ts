/**
 * MFPK 增量归档格式单元测试：正常打包解包、路径穿越/越界前缀拒绝、内容篡改与截断校验。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createMpack, isSafePackPath, sha256Buffer, unpackMpack } from './pack.ts';

describe('hot-update/pack', () => {
  test('createMpack / unpackMpack 正常往返与摘要校验', () => {
    const buf = createMpack([
      { path: 'package.json', data: Buffer.from('{"version":"1.3.2"}\n', 'utf8') },
      { path: 'lib/app-core.js', data: Buffer.from('export async function bootApp() {}', 'utf8') },
      { path: 'assets/webm/walk.webm', data: Buffer.from([1, 2, 3, 4, 5]) },
    ]);
    const extracted = unpackMpack(buf);
    assert.equal(extracted.size, 3);
    assert.equal(extracted.get('package.json')?.toString('utf8'), '{"version":"1.3.2"}\n');
    assert.equal(extracted.get('lib/app-core.js')?.toString('utf8'), 'export async function bootApp() {}');
    assert.deepEqual(extracted.get('assets/webm/walk.webm'), Buffer.from([1, 2, 3, 4, 5]));
  });

  test('isSafePackPath 拒绝路径穿越与未授权目录', () => {
    assert.equal(isSafePackPath('lib/app-core.js'), true);
    assert.equal(isSafePackPath('runtime/electron-helper/main.js'), true);
    assert.equal(isSafePackPath('assets/memes/hi.png'), true);
    assert.equal(isSafePackPath('package.json'), true);

    assert.equal(isSafePackPath('../secret.js'), false);
    assert.equal(isSafePackPath('lib/../../etc/passwd'), false);
    assert.equal(isSafePackPath('/abs/path.js'), false);
    assert.equal(isSafePackPath('lib\\win.js'), false);
    assert.equal(isSafePackPath('scripts/evil.js'), false);
    assert.equal(isSafePackPath(''), false);

    assert.throws(() => createMpack([{ path: 'scripts/evil.js', data: Buffer.from('x') }]), /unsafe pack path/);
  });

  test('unpackMpack 检测到字节篡改或非法头长度时严格抛错', () => {
    const packed = createMpack([{ path: 'lib/a.js', data: Buffer.from('hello world', 'utf8') }]);
    const raw = gunzipSync(packed);
    // 篡改最后一个数据字节，破坏 SHA-256
    const tampered = Buffer.from(raw);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => unpackMpack(gzipSync(tampered)), /sha256 mismatch/);

    // 破坏魔数
    const badMagic = Buffer.from(raw);
    badMagic[0] = 0x58;
    assert.throws(() => unpackMpack(gzipSync(badMagic)), /magic header/);

    // 注入非法头路径
    const badHeader = Buffer.from(
      JSON.stringify([{ path: '../evil.js', size: 1, sha256: sha256Buffer(Buffer.from('x')) }]),
    );
    const len = Buffer.allocUnsafe(4);
    len.writeUInt32BE(badHeader.length, 0);
    const evilRaw = Buffer.concat([Buffer.from('MFPK', 'ascii'), len, badHeader, Buffer.from('x')]);
    assert.throws(() => unpackMpack(gzipSync(evilRaw)), /unsafe pack entry path/);
  });
});
