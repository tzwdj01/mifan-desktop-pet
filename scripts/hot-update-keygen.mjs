/**
 * 生成（或复用）热更新 Ed25519 密钥对，并将公钥自动写入 src/host/hot-update/public-key.ts。
 * 私钥保存于 ~/.dsh/dsh-pet-signing/ed25519-private.pem（权限 0600），绝不输出私钥正文。
 * 用法：node scripts/hot-update-keygen.mjs [--force] [--out <private-pem-path>]
 */
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicKeyTsPath = join(root, 'src', 'host', 'hot-update', 'public-key.ts');
const defaultPrivateKeyPath = join(homedir(), '.dsh', 'dsh-pet-signing', 'ed25519-private.pem');

function parseArgs(argv) {
  let force = false;
  let keyPath = defaultPrivateKeyPath;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') {
      force = true;
    } else if (arg === '--out' && argv[i + 1]) {
      keyPath = resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { force, keyPath };
}

function updatePublicKeyTs(publicKeyPem) {
  const normalized = publicKeyPem.trim();
  const content = [
    '/**',
    ' * 热更新清单 Ed25519 验签公钥（SPKI PEM）。',
    ' * 由 scripts/hot-update-keygen.mjs 自动生成；占位时 isConfiguredPublicKey 返回 false。',
    ' * @module dsh-pet/src/host/hot-update/public-key',
    ' */',
    '',
    `export const HOT_UPDATE_PUBLIC_KEY_PEM = '${normalized.replaceAll('\n', '\\n')}';`,
    '',
    '/** 校验公钥是否已配置为合法非空的 Ed25519 SPKI PEM。 */',
    'export function isConfiguredPublicKey(pem: string = HOT_UPDATE_PUBLIC_KEY_PEM): boolean {',
    '  const trimmed = pem.trim();',
    "  return trimmed.startsWith('-----BEGIN PUBLIC KEY-----') && trimmed.endsWith('-----END PUBLIC KEY-----');",
    '}',
    '',
  ].join('\n');
  writeFileSync(publicKeyTsPath, content, 'utf8');
}

const { force, keyPath } = parseArgs(process.argv.slice(2));
let publicKeyPem;
let reused = false;

if (existsSync(keyPath) && !force) {
  const existingPem = readFileSync(keyPath, 'utf8');
  const keyObj = createPublicKey(existingPem);
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error(`existing key at ${keyPath} is not Ed25519`);
  }
  publicKeyPem = keyObj.export({ type: 'spki', format: 'pem' }).toString('utf8');
  reused = true;
} else {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
  writeFileSync(keyPath, privateKey, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(keyPath, 0o600);
  } catch {
    // Windows 等不支持 POSIX 权限位时忽略
  }
  publicKeyPem = publicKey;
}

updatePublicKeyTs(publicKeyPem);
const fingerprint = createHash('sha256').update(publicKeyPem.trim(), 'utf8').digest('hex').slice(0, 16);
console.log(
  `[hot-update-keygen] ${reused ? 'reused' : 'generated'} Ed25519 keypair: privateKey=${keyPath}, publicKeySynced=${publicKeyTsPath}, fp=${fingerprint}`,
);
