/**
 * 从 CHANGELOG.md 提取指定版本（或组合版本）的更新说明，并附上标准 macOS / Windows 安装说明。
 * 用法：
 *   node scripts/extract-release-notes.mjs --tag v1.3.2 [--include 1.2.1] [--out release-notes.md]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const changelogPath = join(root, 'CHANGELOG.md');

function parseArgs(argv) {
  let tag = '';
  const includes = [];
  let outFile = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === '--tag' || arg === '-t') && argv[i + 1]) {
      tag = argv[i + 1].trim();
      i += 1;
    } else if ((arg === '--include' || arg === '-i') && argv[i + 1]) {
      includes.push(argv[i + 1].trim());
      i += 1;
    } else if ((arg === '--out' || arg === '-o') && argv[i + 1]) {
      outFile = resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { tag, includes, outFile };
}

function normalizeVersion(raw) {
  return raw.trim().replace(/^v/i, '');
}

function extractSections(markdown) {
  const lines = markdown.split(/\r?\n/);
  const sections = [];
  let current = null;
  for (const line of lines) {
    const m = line.match(/^## \[([^\]]+)\](.*)$/);
    if (m) {
      if (current) {
        current.body = current.lines.join('\n').trim();
        sections.push(current);
      }
      current = {
        version: m[1].trim(),
        headingSuffix: m[2].trim(),
        lines: [],
      };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) {
    current.body = current.lines.join('\n').trim();
    sections.push(current);
  }
  return sections;
}

function formatInstallFooter(tag) {
  const ver = normalizeVersion(tag);
  return [
    '### 安装与更新说明',
    '',
    `- **应用内增量热更新**（v1.3.2 起支持）：打开桌面宠物气泡提示或「米饭设置 → 版本与更新」点击 **一键热更新**（已通过 \`Ed25519\` 签名校验），下载完毕点击重启即可切换至 **${tag}**。`,
    '- **开源版本首次安装提示（暂未购买商业代码签名证书）**：',
    '  - **macOS（Apple Silicon `arm64` / Intel `x64`）**：下载对应 `.dmg`，将 **MifanPet** 拖入「应用程序」文件夹。首次打开若系统提示“已损坏 / 无法验证开发者”，在终端执行一次：',
    '    ```bash',
    '    xattr -cr /Applications/MifanPet.app',
    '    ```',
    '    然后正常双击启动（或在「系统设置 → 隐私与安全性」中点击“仍要打开”）。',
    '  - **Windows（64 位 `.exe` 安装包 / `.zip` 免安装版）**：首次运行若触发 Microsoft Defender SmartScreen 拦截，点击「更多信息 → 仍要运行」即可。',
    '',
    `> 完整变更记录：[CHANGELOG.md](https://github.com/tzwdj01/mifan-desktop-pet/blob/main/CHANGELOG.md)（当前版本 \`v${ver}\`）`,
  ].join('\n');
}

const { tag, includes, outFile } = parseArgs(process.argv.slice(2));
if (!tag) {
  throw new Error('missing --tag <vX.Y.Z>');
}

const normalizedTag = tag.startsWith('v') ? tag : `v${tag}`;
const mainVer = normalizeVersion(normalizedTag);
const wantedVersions = [mainVer, ...includes.map(normalizeVersion)];
const changelog = readFileSync(changelogPath, 'utf8');
const sections = extractSections(changelog);

const matched = wantedVersions
  .map((ver) => sections.find((s) => s.version === ver))
  .filter((s) => Boolean(s && s.body));

if (matched.length === 0) {
  throw new Error(`CHANGELOG.md missing section for version(s): ${wantedVersions.join(', ')}`);
}

const parts = [`## 米饭桌面宠物（MifanPet）${normalizedTag}`];
for (const sec of matched) {
  if (matched.length > 1) {
    parts.push(`#### [${sec.version}]${sec.headingSuffix ? ` ${sec.headingSuffix}` : ''}\n\n${sec.body}`);
  } else {
    parts.push(sec.body);
  }
}
parts.push(formatInstallFooter(normalizedTag));

const result = `${parts.join('\n\n')}\n`;
if (outFile) {
  writeFileSync(outFile, result, 'utf8');
  console.log(`[extract-release-notes] wrote ${normalizedTag} notes -> ${outFile}`);
} else {
  process.stdout.write(result);
}
