import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { PetImageRef } from '../host/image-attachment.ts';
import { handleAttachmentRoutes } from '../host/routes/attachment.ts';
import { handleChatRoutes } from '../host/routes/chat.ts';
import type { PetRouteDeps } from '../host/routes/types.ts';
import {
  createStandaloneAttachments,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_IMAGE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
} from './attachments.ts';

function makePng(width: number, height: number, extra = 0): Buffer {
  const buf = Buffer.alloc(24 + extra);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeJpeg(width: number, height: number, sofMarker = 0xc0): Buffer {
  // SOI + APP0 (length 6) + SOF (length 9) + EOI
  const buf = Buffer.alloc(2 + 8 + 11 + 2);
  let p = 0;
  buf[p++] = 0xff;
  buf[p++] = 0xd8;
  // APP0
  buf[p++] = 0xff;
  buf[p++] = 0xe0;
  buf.writeUInt16BE(6, p);
  p += 6;
  // SOF
  buf[p++] = 0xff;
  buf[p++] = sofMarker;
  buf.writeUInt16BE(9, p);
  buf[p + 2] = 8; // precision
  buf.writeUInt16BE(height, p + 3);
  buf.writeUInt16BE(width, p + 5);
  // EOI
  buf[p + 9] = 0xff;
  buf[p + 10] = 0xd9;
  return buf;
}

function makeGif(width: number, height: number, version: 'GIF87a' | 'GIF89a' = 'GIF89a'): Buffer {
  const buf = Buffer.alloc(14);
  buf.write(version, 0, 'latin1');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function makeWebpVp8(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'latin1');
  buf.write('VP8 ', 12, 'latin1');
  buf.writeUInt32LE(10, 16);
  // 3-byte frame tag (bit 0 = 0 keyframe)
  buf[20] = 0x10;
  buf[21] = 0x00;
  buf[22] = 0x00;
  // start code
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return buf;
}

function makeWebpVp8L(width: number, height: number): Buffer {
  const buf = Buffer.alloc(25);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(17, 4);
  buf.write('WEBP', 8, 'latin1');
  buf.write('VP8L', 12, 'latin1');
  buf.writeUInt32LE(5, 16);
  buf[20] = 0x2f;
  const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  buf.writeUInt32LE(packed >>> 0, 21);
  return buf;
}

function makeWebpVp8X(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'latin1');
  buf.write('VP8X', 12, 'latin1');
  buf.writeUInt32LE(10, 16);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

describe('createStandaloneAttachments', () => {
  test('默认限额常量符合契约', () => {
    assert.equal(DEFAULT_MAX_IMAGE_BYTES, 5 * 1024 * 1024);
    assert.equal(DEFAULT_MAX_TOTAL_BYTES, 100 * 1024 * 1024);
    assert.equal(DEFAULT_MAX_FILES, 200);
  });

  test('支持四种图片格式并正确解析宽高，原子落盘且去重', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pet-att-'));
    try {
      const sink = createStandaloneAttachments(root);
      const cases = [
        { mediaType: 'image/png' as const, data: makePng(320, 240), width: 320, height: 240 },
        { mediaType: 'image/jpeg' as const, data: makeJpeg(640, 480, 0xc2), width: 640, height: 480 },
        { mediaType: 'image/gif' as const, data: makeGif(128, 64, 'GIF87a'), width: 128, height: 64 },
        { mediaType: 'image/gif' as const, data: makeGif(256, 128, 'GIF89a'), width: 256, height: 128 },
        { mediaType: 'image/webp' as const, data: makeWebpVp8(800, 600), width: 800, height: 600 },
        { mediaType: 'image/webp' as const, data: makeWebpVp8L(1024, 768), width: 1024, height: 768 },
        { mediaType: 'image/webp' as const, data: makeWebpVp8X(1920, 1080), width: 1920, height: 1080 },
      ];
      const refs = await sink.saveImages(cases.map((c) => ({ mediaType: c.mediaType, data: c.data })));
      assert.equal(refs.length, cases.length);
      for (const [idx, ref] of refs.entries()) {
        const expected = cases[idx]!;
        assert.match(ref.attachmentId, /^sha256:[a-f0-9]{64}$/);
        assert.equal(ref.mediaType, expected.mediaType);
        assert.equal(ref.bytes, expected.data.length);
        assert.equal(ref.width, expected.width);
        assert.equal(ref.height, expected.height);
        const hostPath = sink.imageHostPath?.(ref);
        assert.ok(hostPath && existsSync(hostPath));
      }

      // 重复内容去重：不产生多余文件，也不残余 .part 文件
      const [dup] = await sink.saveImages([{ mediaType: 'image/png', data: cases[0]!.data }]);
      assert.equal(dup?.attachmentId, refs[0]!.attachmentId);
      const files = readdirSync(join(root, 'attachments'));
      assert.equal(files.length, cases.length);
      assert.equal(
        files.some((f) => f.endsWith('.part')),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('拒绝伪造头、零尺寸、空数据及超限字节', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pet-att-invalid-'));
    try {
      const sink = createStandaloneAttachments(root, { maxImageBytes: 64 });
      await assert.rejects(sink.saveImages([{ mediaType: 'image/png', data: makeJpeg(10, 10) }]), /文件头无效|不匹配/);
      await assert.rejects(sink.saveImages([{ mediaType: 'image/webp', data: makePng(10, 10) }]), /文件头无效|不匹配/);
      await assert.rejects(sink.saveImages([{ mediaType: 'image/png', data: makePng(0, 10) }]), /尺寸无效/);
      await assert.rejects(sink.saveImages([{ mediaType: 'image/gif', data: makeGif(10, 0) }]), /尺寸无效/);
      await assert.rejects(sink.saveImages([{ mediaType: 'image/jpeg', data: makeJpeg(0, 10) }]), /尺寸无效/);
      await assert.rejects(sink.saveImages([{ mediaType: 'image/png', data: new Uint8Array(0) }]), /为空/);
      await assert.rejects(sink.saveImages([{ mediaType: 'image/png', data: makePng(10, 10, 100) }]), /过大/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('imageHostPath 严格校验 sha256 格式并阻断路径穿越', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pet-att-path-'));
    try {
      const sink = createStandaloneAttachments(root);
      const [saved] = await sink.saveImages([{ mediaType: 'image/png', data: makePng(16, 16) }]);
      assert.ok(saved);
      assert.ok(sink.imageHostPath?.(saved));

      for (const bad of [
        '',
        '../etc/passwd',
        'sha256:../secret',
        'sha256:' + 'A'.repeat(64),
        'sha256:' + 'a'.repeat(63),
        'sha256:' + '0'.repeat(64), // 合法形状但文件不存在
      ]) {
        assert.equal(sink.imageHostPath?.({ attachmentId: bad }), undefined);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('超过 maxFiles 或 maxTotalBytes 时按 mtimeMs 淘汰最旧附件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pet-att-evict-'));
    try {
      const sink = createStandaloneAttachments(root, { maxFiles: 2, maxTotalBytes: 200 });
      const [r1] = await sink.saveImages([{ mediaType: 'image/png', data: makePng(10, 10, 20) }]); // 44B
      const [r2] = await sink.saveImages([{ mediaType: 'image/png', data: makePng(20, 20, 20) }]); // 44B
      const p1 = sink.imageHostPath?.(r1!);
      const p2 = sink.imageHostPath?.(r2!);
      assert.ok(p1 && p2);
      // 显式拉开 mtimeMs，确保 r1 最旧
      const baseTime = Date.now() / 1000 - 100;
      utimesSync(p1, baseTime, baseTime);
      utimesSync(p2, baseTime + 10, baseTime + 10);

      const [r3] = await sink.saveImages([{ mediaType: 'image/png', data: makePng(30, 30, 20) }]); // 44B
      assert.equal(sink.imageHostPath?.(r1!), undefined, '最旧的 r1 应因 maxFiles=2 被淘汰');
      assert.ok(sink.imageHostPath?.(r2!), 'r2 应保留');
      assert.ok(sink.imageHostPath?.(r3!), 'r3 应保留');

      // 再写入一个 170 字节的图（总字节 > 200），应淘汰较旧的 r2
      const p3 = sink.imageHostPath?.(r3!);
      assert.ok(p3);
      utimesSync(p2, baseTime + 10, baseTime + 10);
      utimesSync(p3, baseTime + 20, baseTime + 20);
      const [r4] = await sink.saveImages([{ mediaType: 'image/png', data: makePng(40, 40, 146) }]); // 170B
      assert.equal(sink.imageHostPath?.(r2!), undefined, 'r2 应因 maxTotalBytes=200 被淘汰');
      assert.equal(sink.imageHostPath?.(r3!), undefined, 'r3 与 r4 合计 214 > 200，也应被淘汰');
      assert.ok(sink.imageHostPath?.(r4!), '最新的 r4 应保留');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('与 handleChatRoutes 及 handleAttachmentRoutes 联动：上传落盘后再按 id 取回文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pet-att-route-'));
    try {
      const sink = createStandaloneAttachments(root);
      const chatCalls: Array<{ petId: string; text: string; image?: PetImageRef }> = [];
      const deps = {
        configPaths: {},
        log: { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} },
        memoryPath: join(root, 'memory.json'),
        memoryRounds: () => 5,
        readMemory: async () => ({}),
        requirePet: () => ({ ok: true, petId: 'main', entry: 'main', conf: {} }),
        optionalService: (name: string) => (name === 'attachments' ? sink : undefined),
        chatWithPet: async (petId: string, text: string, image?: PetImageRef) => {
          chatCalls.push({ petId, text, image });
          return { ok: true as const, text: '收到图片' };
        },
      } as unknown as PetRouteDeps;

      const png = makePng(120, 80);
      const postRes = await handleChatRoutes(deps, {
        url: new URL('http://127.0.0.1/dsh-pet-7340/chat?pet=main&surface=web'),
        rest: 'chat',
        method: 'POST',
        body: JSON.stringify({
          text: '看看这张图',
          attachment: { mediaType: 'image/png', data: png.toString('base64') },
        }),
      });
      assert.equal(postRes?.kind, 'json');
      assert.equal((postRes as { obj: { ok: boolean } }).obj.ok, true);
      assert.equal(chatCalls.length, 1);
      const ref = chatCalls[0]!.image!;
      assert.equal(ref.width, 120);
      assert.equal(ref.height, 80);

      const getUrl = new URL('http://127.0.0.1/dsh-pet-7340/attachment');
      getUrl.searchParams.set('id', ref.attachmentId);
      const getRes = await handleAttachmentRoutes(deps, { url: getUrl, rest: 'attachment', method: 'GET' });
      assert.equal(getRes?.kind, 'file');
      assert.equal((getRes as { contentType: string }).contentType, 'image/png');
      assert.equal((getRes as { file: string }).file, sink.imageHostPath?.(ref));

      // 假图片头走 POST /chat 会被 saveImages 拒绝
      const badRes = await handleChatRoutes(deps, {
        url: new URL('http://127.0.0.1/dsh-pet-7340/chat?pet=main&surface=web'),
        rest: 'chat',
        method: 'POST',
        body: JSON.stringify({
          text: '假图',
          attachment: { mediaType: 'image/png', data: Buffer.from('not-png').toString('base64') },
        }),
      });
      assert.equal(badRes?.kind, 'json');
      assert.equal((badRes as { obj: { ok: boolean; reason: string } }).obj.ok, false);
      assert.equal((badRes as { obj: { reason: string } }).obj.reason, 'generate-error');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
