/**
 * 品牌契约常量叶子：集中定义「米饭（Mifan）」桌面宠物的展示名称、包标识、应用 ID、数据目录与发布仓库配置。
 * 不 import 任何模块：宿主半侧与独立打包脚本可直接引用本文件，不经 shared/index 桶。
 * @module dsh-pet/src/shared/brand
 */

/** 应用与设置页主展示名称。 */
export const BRAND_DISPLAY_NAME = '米饭桌宠';
/** 宠物角色中文名。 */
export const BRAND_PET_NAME = '米饭';
/** 宠物角色英文名。 */
export const BRAND_EN_NAME = 'Mifan';
/** 桌面端安装包与窗口产品名。 */
export const BRAND_PRODUCT_NAME = 'MifanPet';
/** npm / Electron 包名。 */
export const BRAND_PACKAGE_NAME = 'mifan-desktop-pet';
/** 桌面端应用唯一标识（electron-builder appId / bundle ID）。 */
export const BRAND_APP_ID = 'com.mifan.pet';
/** Windows 应用主进程 AUMID。 */
export const BRAND_AUMID_APP = 'com.mifan.pet.app';
/** Windows 桌面 Helper 进程 AUMID。 */
export const BRAND_AUMID_HELPER = 'com.mifan.pet.helper';
/** Electron Helper 进程应用目录名（app.setName，沿用 dsh-pet-electron-helper 以兼容老用户数据目录）。 */
export const BRAND_DESKTOP_APP_NAME = 'dsh-pet-electron-helper';
/** 本地持久化数据子目录名（沿用 dsh-pet，确保升级后老用户配置与记忆不丢失）。 */
export const BRAND_DATA_DIR_NAME = 'dsh-pet';
/** GitHub 发布仓库所属组织/用户名。 */
export const BRAND_GITHUB_OWNER = 'tzwdj01';
/** GitHub 发布仓库名。 */
export const BRAND_GITHUB_REPO = 'mifan-desktop-pet';
/** GitHub Releases 下载地址白名单正则。 */
export const BRAND_RELEASES_URL_RE = /^https:\/\/github\.com\/tzwdj01\/mifan-desktop-pet\/releases(?:\/|$)/;
