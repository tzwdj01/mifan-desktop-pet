/**
 * 轻量级热更新包格式（MFPK）编解码与安全校验，零外部依赖（仅用 node:crypto 与 node:zlib）。
 * 格式：4 字节魔数 "MFPK" + 4 字节大端头长度 + UTF-8 JSON 头（path/size/sha256）+ 串联原始文件字节，整体 gzip。
 * @module dsh-pet/src/host/hot-update/pack
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';

const MAGIC = Buffer.from('MFPK', 'ascii');
const MAX_HEADER_BYTES = 8 * 1024 * 1024;
const ALLOWED_PREFIXES = ['lib/', 'runtime/electron-helper/', 'assets/'] as const;

export interface PackEntryInput {
  path: string;
  data: Buffer;
}

interface PackHeaderEntry {
  path: string;
  size: number;
  sha256: string;
}

/** 计算内存 Buffer 的 SHA-256 小写十六进制摘要。 */
export function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** 计算本地文件的 SHA-256 小写十六进制摘要。 */
export function sha256File(filePath: string): string {
  return sha256Buffer(readFileSync(filePath));
}

/** 严格校验包内相对路径：禁止绝对路径、反斜杠、.. 穿越及未授权目录写入。 */
export function isSafePackPath(rel: string): boolean {
  if (!rel || typeof rel !== 'string') return false;
  if (rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  const parts = rel.split('/');
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (!seg || seg === '.' || seg === '..') return false;
  }
  if (rel === 'package.json') return true;
  return ALLOWED_PREFIXES.some((prefix) => rel.startsWith(prefix));
}

/** 把多个文件打成 gzip 压缩的 MFPK 增量包。 */
export function createMpack(entries: readonly PackEntryInput[]): Buffer {
  const header: PackHeaderEntry[] = [];
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    if (!isSafePackPath(entry.path)) {
      throw new Error(`unsafe pack path: ${entry.path}`);
    }
    const buf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    header.push({
      path: entry.path,
      size: buf.length,
      sha256: sha256Buffer(buf),
    });
    chunks.push(buf);
  }
  const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
  if (headerBuf.length > MAX_HEADER_BYTES) {
    throw new Error('pack header exceeds maximum allowed size');
  }
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);
  const raw = Buffer.concat([MAGIC, lenBuf, headerBuf, ...chunks]);
  return gzipSync(raw, { level: 9 });
}

/** 解包 MFPK 增量包并逐文件校验路径安全、字节长度与 SHA-256。 */
export function unpackMpack(compressed: Buffer): Map<string, Buffer> {
  const raw = gunzipSync(compressed);
  if (raw.length < 8 || !raw.subarray(0, 4).equals(MAGIC)) {
    throw new Error('invalid MFPK magic header');
  }
  const headerLen = raw.readUInt32BE(4);
  if (headerLen === 0 || headerLen > MAX_HEADER_BYTES || 8 + headerLen > raw.length) {
    throw new Error('invalid MFPK header length');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.subarray(8, 8 + headerLen).toString('utf8'));
  } catch {
    throw new Error('corrupt MFPK header JSON');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('MFPK header must be an array');
  }
  const out = new Map<string, Buffer>();
  let offset = 8 + headerLen;
  for (const item of parsed) {
    if (!item || typeof item !== 'object') {
      throw new Error('invalid MFPK entry');
    }
    const rec = item as Record<string, unknown>;
    const rel = rec.path;
    const size = rec.size;
    const sha256 = rec.sha256;
    if (typeof rel !== 'string' || !isSafePackPath(rel)) {
      throw new Error(`rejected unsafe pack entry path: ${String(rel)}`);
    }
    if (out.has(rel)) {
      throw new Error(`duplicate pack entry path: ${rel}`);
    }
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0 || offset + size > raw.length) {
      throw new Error(`invalid entry size for ${rel}`);
    }
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`invalid sha256 metadata for ${rel}`);
    }
    const slice = Buffer.from(raw.subarray(offset, offset + size));
    offset += size;
    if (sha256Buffer(slice) !== sha256) {
      throw new Error(`sha256 mismatch for pack entry: ${rel}`);
    }
    out.set(rel, slice);
  }
  if (offset !== raw.length) {
    throw new Error('trailing unexpected bytes in MFPK payload');
  }
  return out;
}
