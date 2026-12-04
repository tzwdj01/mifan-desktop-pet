/**
 * 包内路径常量与覆盖层（hot-update overlay）优先解析器。
 *
 * 只做路径计算，不读盘解析内容（resolvePackagePath 仅检查存在性决定取覆盖层还是内置 app.asar）；
 * 必须始终成立：所有包内素材与构建产物路径都从这里派生，不得在别处另算 `new URL('..', import.meta.url)`。
 * @module dsh-pet/src/host/paths
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 本包目录：宿主构建产物位于 lib/，其上一级即包根（热更新激活时指向 overlay 根）。 */
export const PACKAGE_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** 随安装包固化的基础包目录（热更新未开启或未传 DSH_PET_BUNDLED_ROOT 时与 PACKAGE_ROOT 一致）。 */
export const BUNDLED_ROOT = process.env.DSH_PET_BUNDLED_ROOT ? resolve(process.env.DSH_PET_BUNDLED_ROOT) : PACKAGE_ROOT;

/** 当前进程是否正在从热更新覆盖层运行。 */
export const OVERLAY_ACTIVE = BUNDLED_ROOT !== PACKAGE_ROOT;

/** 按「当前包根（覆盖层） → 内置包根（app.asar）」顺序返回候选目录（自动去重）。 */
export function packageSearchDirs(...segments: string[]): string[] {
  const primary = join(PACKAGE_ROOT, ...segments);
  if (!OVERLAY_ACTIVE) return [primary];
  return [primary, join(BUNDLED_ROOT, ...segments)];
}

/** 按「当前包根（覆盖层） → 内置包根（app.asar）」顺序解析具体文件，找不到时回落主路径。 */
export function resolvePackagePath(...segments: string[]): string {
  const primary = join(PACKAGE_ROOT, ...segments);
  if (!OVERLAY_ACTIVE || existsSync(primary)) return primary;
  const bundled = join(BUNDLED_ROOT, ...segments);
  return existsSync(bundled) ? bundled : primary;
}

/** 包内 assets 根（主目录：写入/优先探测用；只读资源建议走 resolvePackagePath / packageSearchDirs）。 */
export const PACKAGE_ROOT_ASSETS = join(PACKAGE_ROOT, 'assets');

/** 包内表情包目录（表情包池的最后一环：assets/memes/<名称>.png） */
export const PACKAGE_MEMES_DIR = join(PACKAGE_ROOT_ASSETS, 'memes');
