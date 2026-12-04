/**
 * 构建热更新增量产物：
 *   - mifan-code-v<version>.mpack（package.json + lib/* + runtime/electron-helper/* + 顶层配置/图标）
 *   - mifan-pack-{webm,memes,sound,fonts,pic}-v<version>.mpack
 *   - hot-manifest.json（记录所有文件 SHA-256、pack 归属与 minElectronVersion）
 *   - hot-manifest.json.sig（如提供 Ed25519 私钥，则生成 Base64 签名）
 * 用法：node scripts/build-hot-update.mjs [--out <dir>] [--key <pem-path>] [--requires-full-installer] [--require-sig]
 */
import { createHash, createPrivateKey, sign as cryptoSign } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAGIC = Buffer.from('MFPK', 'ascii');
const TOP_LEVEL_CODE_ASSETS = new Set([
  'assets/config.jsonc',
  'assets/logo.png',
  'assets/trayTemplate.png',
  'assets/trayTemplate@2x.png',
  'assets/main-character.png',
]);
const PACK_DIRS = ['webm', 'memes', 'sound', 'fonts', 'pic'];

function parseArgs(argv) {
  let outDir = join(root, 'dist-hot-update');
  let keyPath = '';
  let requiresFullInstaller = false;
  let requireSig = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      outDir = resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--key' && argv[i + 1]) {
      keyPath = resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--requires-full-installer') {
      requiresFullInstaller = true;
    } else if (arg === '--require-sig') {
      requireSig = true;
    }
  }
  return { outDir, keyPath, requiresFullInstaller, requireSig };
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function createMpack(entries) {
  const header = [];
  const chunks = [];
  for (const entry of entries) {
    header.push({
      path: entry.path,
      size: entry.data.length,
      sha256: sha256(entry.data),
    });
    chunks.push(entry.data);
  }
  const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);
  return gzipSync(Buffer.concat([MAGIC, lenBuf, headerBuf, ...chunks]), { level: 9 });
}

function walkFiles(dir, relPrefix) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const fullPath = join(dir, entry.name);
    const relPath = relPrefix ? posix.join(relPrefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, relPath));
    } else if (entry.isFile()) {
      results.push({ fullPath, relPath });
    }
  }
  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

function readMinElectronVersion(pkg) {
  const ymlPath = join(root, 'electron-builder.yml');
  if (existsSync(ymlPath)) {
    const raw = readFileSync(ymlPath, 'utf8');
    const match = raw.match(/^electronVersion:\s*['"]?([0-9]+\.[0-9]+\.[0-9]+[^\s'"]*)['"]?/m);
    if (match?.[1]) return match[1].trim();
  }
  const dep = String(pkg?.devDependencies?.electron ?? '43.3.0').replace(/^[~^>=<\s]+/, '');
  return dep || '43.3.0';
}

function resolveSigningKeyPem(keyPath) {
  if (keyPath) {
    return readFileSync(keyPath, 'utf8');
  }
  const envKey = String(process.env.HOT_UPDATE_ED25519_PRIVATE_KEY ?? '').trim();
  if (envKey) return `${envKey}\n`;
  const defaultPath = join(homedir(), '.dsh', 'dsh-pet-signing', 'ed25519-private.pem');
  if (existsSync(defaultPath)) {
    return readFileSync(defaultPath, 'utf8');
  }
  return '';
}

const { outDir, keyPath, requiresFullInstaller, requireSig } = parseArgs(process.argv.slice(2));
const pkgRaw = readFileSync(join(root, 'package.json'));
const pkg = JSON.parse(pkgRaw.toString('utf8'));
const version = String(pkg.version || '').trim();
if (!version) {
  throw new Error('package.json missing version');
}
const minElectronVersion = readMinElectronVersion(pkg);

const codeEntries = [];
const filesMeta = {};

function addEntry(relPath, data, packKey) {
  const digest = sha256(data);
  filesMeta[relPath] = packKey
    ? { sha256: digest, size: data.length, pack: packKey }
    : { sha256: digest, size: data.length };
}

// 1. package.json
codeEntries.push({ path: 'package.json', data: pkgRaw });
addEntry('package.json', pkgRaw, 'code');

// 2. lib/**（排除固定底座 lib/app.js 与源码映射/声明目录）
for (const file of walkFiles(join(root, 'lib'), 'lib')) {
  if (file.relPath === 'lib/app.js' || file.relPath === 'lib/app.js.map') continue;
  if (file.relPath.startsWith('lib/types/') || file.relPath.endsWith('.map') || file.relPath.endsWith('.d.ts'))
    continue;
  const data = readFileSync(file.fullPath);
  codeEntries.push({ path: file.relPath, data });
  addEntry(file.relPath, data, 'code');
}

// 3. runtime/electron-helper/**
for (const file of walkFiles(join(root, 'runtime', 'electron-helper'), 'runtime/electron-helper')) {
  const data = readFileSync(file.fullPath);
  codeEntries.push({ path: file.relPath, data });
  addEntry(file.relPath, data, 'code');
}

// 4. 顶层轻量资源（归入 codeBundle）
for (const relPath of TOP_LEVEL_CODE_ASSETS) {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) continue;
  const data = readFileSync(fullPath);
  codeEntries.push({ path: relPath, data });
  addEntry(relPath, data, 'code');
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const codeFileName = `mifan-code-v${version}.mpack`;
const codeBuf = createMpack(codeEntries);
writeFileSync(join(outDir, codeFileName), codeBuf);

const packsMeta = {};
for (const packName of PACK_DIRS) {
  const dir = join(root, 'assets', packName);
  const walked = walkFiles(dir, `assets/${packName}`);
  if (walked.length === 0) continue;
  const packEntries = [];
  for (const file of walked) {
    const data = readFileSync(file.fullPath);
    packEntries.push({ path: file.relPath, data });
    addEntry(file.relPath, data, packName);
  }
  const archiveName = `mifan-pack-${packName}-v${version}.mpack`;
  const archiveBuf = createMpack(packEntries);
  writeFileSync(join(outDir, archiveName), archiveBuf);
  packsMeta[packName] = {
    releaseTag: `v${version}`,
    file: archiveName,
    sha256: sha256(archiveBuf),
    size: archiveBuf.length,
  };
}

const manifest = {
  schemaVersion: 1,
  version,
  publishedAt: new Date().toISOString(),
  minElectronVersion,
  requiresFullInstaller,
  codeBundle: {
    releaseTag: `v${version}`,
    file: codeFileName,
    sha256: sha256(codeBuf),
    size: codeBuf.length,
  },
  packs: packsMeta,
  files: filesMeta,
};

const manifestBuf = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
writeFileSync(join(outDir, 'hot-manifest.json'), manifestBuf);

const signingKeyPem = resolveSigningKeyPem(keyPath);
let signed = false;
if (signingKeyPem) {
  const keyObj = createPrivateKey(signingKeyPem);
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error('HOT_UPDATE_ED25519_PRIVATE_KEY must be an Ed25519 private key');
  }
  const sig = cryptoSign(null, manifestBuf, keyObj).toString('base64');
  writeFileSync(join(outDir, 'hot-manifest.json.sig'), `${sig}\n`, 'utf8');
  signed = true;
} else if (requireSig) {
  throw new Error('missing Ed25519 private key for hot-manifest.json signing');
}

console.log(
  `[build-hot-update] v${version} built -> ${outDir} (code=${codeFileName} ${(codeBuf.length / 1024).toFixed(1)} KiB, packs=${Object.keys(packsMeta).length}, files=${Object.keys(filesMeta).length}, signed=${signed})`,
);
