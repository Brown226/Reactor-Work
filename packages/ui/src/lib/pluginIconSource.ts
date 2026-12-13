import browserUseIconUrl from "@/assets/plugin-icons/browser-use.png";
import designIconUrl from "@/assets/plugin-icons/design.png";
import documentsIconUrl from "@/assets/plugin-icons/documents.png";
import obsidianIconUrl from "@/assets/plugin-icons/obsidian.png";
import pdfIconUrl from "@/assets/plugin-icons/pdf.png";
import pluginCreatorIconUrl from "@/assets/plugin-icons/plugin-creator.png";
import presentationsIconUrl from "@/assets/plugin-icons/presentations.png";
import skillCreatorIconUrl from "@/assets/plugin-icons/skill-creator.png";
import spreadsheetsIconUrl from "@/assets/plugin-icons/spreadsheets.png";
import superpowersIconUrl from "@/assets/plugin-icons/superpowers.png";
import visualizeIconUrl from "@/assets/plugin-icons/visualize.png";
import zcodeGuideIconUrl from "@/assets/plugin-icons/zcode-guide.png";
import { isTrustedImageUrl } from "@/lib/trustedImageUrl.js";
import { resolveServerAssetUrl } from "@/lib/serverAssetUrl.js";

const OFFICIAL_PLUGIN_ICON_BY_ID: Readonly<Record<string, string>> = {
  "browser-use@zcode-plugins-official": browserUseIconUrl,
  "design@zcode-plugins-official": designIconUrl,
  "documents@zcode-plugins-official": documentsIconUrl,
  "obsidian@zcode-plugins-official": obsidianIconUrl,
  "pdf@zcode-plugins-official": pdfIconUrl,
  "plugin-creator@zcode-plugins-official": pluginCreatorIconUrl,
  "presentations@zcode-plugins-official": presentationsIconUrl,
  "skill-creator@zcode-plugins-official": skillCreatorIconUrl,
  "spreadsheets@zcode-plugins-official": spreadsheetsIconUrl,
  "superpowers@zcode-plugins-official": superpowersIconUrl,
  "visualize@zcode-plugins-official": visualizeIconUrl,
  "zcode-guide@zcode-plugins-official": zcodeGuideIconUrl,
  // file-tools / ocr-tools / dwg-tools 无自有图标：与 definitions 的 listing 一致复用 documents 图标
  // （三者的 listing.icon 都指向 documents/icon.png；内网 CDN 不可达时这里兜底）。
  "file-tools@zcode-plugins-official": documentsIconUrl,
  "ocr-tools@zcode-plugins-official": documentsIconUrl,
  "dwg-tools@zcode-plugins-official": documentsIconUrl,
};

const TRUSTED_BUNDLED_PLUGIN_ICONS = new Set(Object.values(OFFICIAL_PLUGIN_ICON_BY_ID));

/** 按完整身份解析客户端自有图标，避免商店、候选和消息各自维护不同例外。 */
export function resolvePluginIconSource(
  pluginId: string | undefined,
  icon?: string,
): string | undefined {
  if (pluginId) {
    const bundledIcon = OFFICIAL_PLUGIN_ICON_BY_ID[pluginId];
    if (bundledIcon) return bundledIcon;
  }
  // 服务端插件图标用 PUBLIC_URL 拼地址（内网常是管理台端口），与登录的 API origin
  // 不一致时会被信任判定拒绝而退化成通用图标；先按白名单收敛 origin 再判定。
  const resolved = resolveServerAssetUrl(icon);
  return isTrustedImageUrl(resolved ?? undefined) ? (resolved ?? undefined) : undefined;
}

/**
 * 按插件名解析官方内置插件的完整身份。
 *
 * 技能目录只下发 `pluginName`（不含 marketplace 身份），要让插件来源的技能行复用插件图标，
 * 只能按名字对官方内置表；非官方插件返回 undefined，由调用方回退通用技能图标。
 */
export function resolveOfficialPluginIdByName(pluginName: string | undefined): string | undefined {
  const name = pluginName?.trim();
  if (!name) return undefined;
  const pluginId = `${name}@zcode-plugins-official`;
  return OFFICIAL_PLUGIN_ICON_BY_ID[pluginId] ? pluginId : undefined;
}

/** Session 投影已完成身份匹配；仅放行固定打包资源，不放宽任意本地 URL。 */
export function isTrustedPluginIconSource(icon: string | undefined): icon is string {
  return Boolean(icon && TRUSTED_BUNDLED_PLUGIN_ICONS.has(icon)) || isTrustedImageUrl(icon);
}
