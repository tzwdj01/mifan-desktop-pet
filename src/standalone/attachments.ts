/**
 * 独立模式本地图片附件存储：头校验、真实尺寸解析、SHA-256 去重落盘与按时间淘汰。
 *
 * 实现宿主侧 `PetImageSink` 契约，不依赖任何第三方图片解码库；
 * 必须始终成立：仅接受经过魔数与尺寸校验的四类图片，路径只由合法 sha256 推导，零路径穿越。
 * @module dsh-pet/src/standalone/attachments
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PetImageLocator, PetImageMediaType, PetImageRef, PetImageSink } from '../host/image-attachment.ts';

/** 单张图片默认字节上限：5 MiB。 */
export const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** 附件目录总容量默认上限：100 MiB。 */
export const DEFAULT_MAX_TOTAL_BYTES = 100 * 1024 * 1024;

/** 附件目录文件数默认上限：200 个。 */
export const DEFAULT_MAX_FILES = 200;

const ALLOWED_MEDIA_TYPES: ReadonlySet<string> = new Set<PetImageMediaType>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const ATTACHMENT_ID_RE = /^sha256:([a-f0-9]{64})$/;
const HEX_FILENAME_RE = /^[a-f0-9]{64}$/;

/** 创建独立模式图片附件服务的选项。 */
export interface StandaloneAttachmentsOptions {
  /** 单张图片最大字节数，默认 5 MiB。 */
  maxImageBytes?: number;
  /** 附件目录总字节数上限，默认 100 MiB。 */
  maxTotalBytes?: number;
  /** 附件目录最大文件数，默认 200。 */
  maxFiles?: number;
}

interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

function parsePngDimensions(buf: Buffer): ImageDimensions | undefined {
  if (buf.length < 24) return undefined;
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return undefined;
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function isSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function parseJpegDimensions(buf: Buffer): ImageDimensions | undefined {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return undefined;
  let offset = 2;
  while (offset < buf.length) {
    if (buf[offset] !== 0xff) return undefined;
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) return undefined;
    const marker = buf[offset++]!;
    if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 2 > buf.length) return undefined;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2) return undefined;
    if (isSofMarker(marker)) {
      if (segLen < 7 || offset + 7 > buf.length) return undefined;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { width, height };
    }
    if (offset + segLen > buf.length) return undefined;
    offset += segLen;
  }
  return undefined;
}

function parseGifDimensions(buf: Buffer): ImageDimensions | undefined {
  if (buf.length < 10) return undefined;
  const tag = buf.toString('latin1', 0, 6);
  if (tag !== 'GIF87a' && tag !== 'GIF89a') return undefined;
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

function parseWebpDimensions(buf: Buffer): ImageDimensions | undefined {
  if (buf.length < 20) return undefined;
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return undefined;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('latin1', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (chunkId === 'VP8 ') {
      if (chunkSize < 10 || dataStart + 10 > buf.length) return undefined;
      if ((buf[dataStart]! & 1) !== 0) return undefined;
      if (buf[dataStart + 3] !== 0x9d || buf[dataStart + 4] !== 0x01 || buf[dataStart + 5] !== 0x2a) return undefined;
      const width = buf.readUInt16LE(dataStart + 6) & 0x3fff;
      const height = buf.readUInt16LE(dataStart + 8) & 0x3fff;
      return { width, height };
    }
    if (chunkId === 'VP8L') {
      if (chunkSize < 5 || dataStart + 5 > buf.length) return undefined;
      if (buf[dataStart] !== 0x2f) return undefined;
      const bits = buf.readUInt32LE(dataStart + 1);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { width, height };
    }
    if (chunkId === 'VP8X') {
      if (chunkSize < 10 || dataStart + 10 > buf.length) return undefined;
      const width = (buf[dataStart + 4]! | (buf[dataStart + 5]! << 8) | (buf[dataStart + 6]! << 16)) + 1;
      const height = (buf[dataStart + 7]! | (buf[dataStart + 8]! << 8) | (buf[dataStart + 9]! << 16)) + 1;
      return { width, height };
    }
    const step = 8 + chunkSize + (chunkSize & 1);
    if (step <= 8 || offset + step > buf.length) break;
    offset += step;
  }
  return undefined;
}

function parseImageDimensions(mediaType: PetImageMediaType, bytes: Uint8Array): ImageDimensions {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let dims: ImageDimensions | undefined;
  switch (mediaType) {
    case 'image/png':
      dims = parsePngDimensions(buf);
      break;
    case 'image/jpeg':
      dims = parseJpegDimensions(buf);
      break;
    case 'image/gif':
      dims = parseGifDimensions(buf);
      break;
    case 'image/webp':
      dims = parseWebpDimensions(buf);
      break;
  }
  if (!dims) {
    throw new Error(`图片文件头无效或与声明类型 ${mediaType} 不匹配`);
  }
  if (!Number.isInteger(dims.width) || !Number.isInteger(dims.height) || dims.width <= 0 || dims.height <= 0) {
    throw new Error('图片尺寸无效（宽高必须大于 0）');
  }
  return dims;
}

async function evictOldestFiles(
  dir: string,
  maxFiles: number,
  maxTotalBytes: number,
  protectedNames: ReadonlySet<string>,
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  const records: Array<{ name: string; path: string; size: number; mtimeMs: number; isProtected: boolean }> = [];
  let totalBytes = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !HEX_FILENAME_RE.test(entry.name)) continue;
    const filePath = join(dir, entry.name);
    try {
      const info = await stat(filePath);
      totalBytes += info.size;
      records.push({
        name: entry.name,
        path: filePath,
        size: info.size,
        mtimeMs: info.mtimeMs,
        isProtected: protectedNames.has(entry.name),
      });
    } catch {
      // 文件可能在并发下已被移除，跳过。
    }
  }
  if (records.length <= maxFiles && totalBytes <= maxTotalBytes) return;

  // 同毫秒内写入时优先保留本轮刚保存的文件，其余按 mtimeMs 从旧到新淘汰。
  records.sort((a, b) => {
    if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
    if (a.isProtected !== b.isProtected) return a.isProtected ? 1 : -1;
    return a.name.localeCompare(b.name);
  });

  let remainingCount = records.length;
  for (const item of records) {
    if (remainingCount <= maxFiles && totalBytes <= maxTotalBytes) break;
    try {
      await unlink(item.path);
    } catch {
      // 忽略 ENOENT 等并发删除。
    }
    remainingCount -= 1;
    totalBytes -= item.size;
  }
}

/**
 * 创建基于本地目录的独立模式图片附件服务。
 * @param userRoot - 用户数据根目录（附件存放在其下的 `attachments` 子目录）。
 * @param opts - 可选的单图大小、总大小与最大文件数限制。
 * @returns 符合 `PetImageSink` 契约的附件服务实例。
 */
export function createStandaloneAttachments(userRoot: string, opts?: StandaloneAttachmentsOptions): PetImageSink {
  const maxImageBytes = opts?.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const maxTotalBytes = opts?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxFiles = opts?.maxFiles ?? DEFAULT_MAX_FILES;
  const dir = join(userRoot, 'attachments');

  return {
    imageLimits: { maxImageBytes },

    async saveImages(inputs): Promise<readonly PetImageRef[]> {
      const prepared: Array<{ data: Uint8Array; mediaType: PetImageMediaType; hex: string; dims: ImageDimensions }> =
        [];
      for (const item of inputs) {
        if (!ALLOWED_MEDIA_TYPES.has(item.mediaType)) {
          throw new Error(`不支持的图片媒体类型：${String(item.mediaType)}`);
        }
        if (item.data.byteLength === 0) {
          throw new Error('图片内容为空');
        }
        if (item.data.byteLength > maxImageBytes) {
          throw new Error(`图片过大（上限 ${maxImageBytes} 字节，请压缩或降低分辨率）`);
        }
        const dims = parseImageDimensions(item.mediaType, item.data);
        const hex = createHash('sha256').update(item.data).digest('hex');
        prepared.push({ data: item.data, mediaType: item.mediaType, hex, dims });
      }

      if (prepared.length === 0) return [];
      await mkdir(dir, { recursive: true });

      const refs: PetImageRef[] = [];
      const savedNames = new Set<string>();
      for (const item of prepared) {
        const partPath = join(dir, `${item.hex}.part`);
        const finalPath = join(dir, item.hex);
        try {
          await writeFile(partPath, item.data);
          await rename(partPath, finalPath);
        } catch (err) {
          await unlink(partPath).catch(() => {});
          throw err;
        }
        savedNames.add(item.hex);
        refs.push({
          attachmentId: `sha256:${item.hex}`,
          mediaType: item.mediaType,
          bytes: item.data.byteLength,
          width: item.dims.width,
          height: item.dims.height,
        });
      }

      await evictOldestFiles(dir, maxFiles, maxTotalBytes, savedNames);
      return refs;
    },

    imageHostPath(ref: PetImageLocator): string | undefined {
      if (!ref || typeof ref.attachmentId !== 'string') return undefined;
      const match = ATTACHMENT_ID_RE.exec(ref.attachmentId);
      if (!match) return undefined;
      const filePath = join(dir, match[1]!);
      return existsSync(filePath) ? filePath : undefined;
    },
  };
}
