export interface DefaultPluginMarketplace {
  id: string;
  source: string;
  name: string;
  description: string;
  pluginCount: number;
  lastUpdated?: string;
}

export const ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "zcode-plugins-official";

/** Server-V2 托管的企业插件市场 id；桌面端登录后自动接入。 */
export const REACTOR_PLUGIN_MARKETPLACE_ID = "reactor-plugins";

/**
 * Claude Code 官方市场（GitHub git 源）。它不是 ZCode 的强依赖：GitHub 不可达时刷新必然失败，
 * 该失败不应作为错误提示打扰用户，UI 侧按此 id 静默处理其刷新失败（任何原因）。
 */
export const CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "claude-plugins-official";

/** Settings 三类资源发现共用；Bootstrap 单测与官方 definition 的 defaultEnabled 机械对照。 */
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  "browser-use@zcode-plugins-official",
  "documents@zcode-plugins-official",
  "pdf@zcode-plugins-official",
  "presentations@zcode-plugins-official",
  "spreadsheets@zcode-plugins-official",
  // node_repl 宿主：不进市场、不对用户露出，也不贡献任何 skill/command/subagent，但必须
  // 始终可用 —— node_repl 的注册门禁是「Browser Use 或 Computer Use 任一启用」，宿主自己
  // 不参与那个判断。Browser Use 默认开着，宿主若默认关就等于它上来就没有宿主。
  "node-repl-host@zcode-plugins-official",
  "skill-creator@zcode-plugins-official",
  "plugin-creator@zcode-plugins-official",
  "zcode-guide@zcode-plugins-official",
  // 审查技能：文件审查板块的 6 个技能随包内置（草稿区审查快捷卡片按技能名硬绑定它）。
  // 该集合必须与 official-plugin-definitions.ts 里标了 defaultEnabled 的插件逐一对应，
  // bootstrap 的 default-enabled-ids.test.ts 机械对照两者。
  "review-skills@zcode-plugins-official",
  // 2026-12-09：obsidian / accounting-and-reporting / research / analytics /
  // file-tools / ocr-tools / dwg-tools / visualize / zcode-mcp-app-dev 已从内置移出，
  // 改由企业服务端 reactor-plugins 市场按需安装（管理员可下架与热更新），
  // 故不再出现在默认启用集合里。
]);

// 内网部署：不再内置任何外网市场源。官方内置插件由本地 seed 目录提供，
// 企业插件由 Server-V2 的 reactor-plugins 市场提供。
export const DEFAULT_PLUGIN_MARKETPLACES: DefaultPluginMarketplace[] = [];

// 商店「公开」分段：官方内置插件（本地） + 企业服务端插件。
export const PUBLIC_STORE_MARKETPLACE_IDS = [
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  REACTOR_PLUGIN_MARKETPLACE_ID,
] as const;

export function isPublicStoreMarketplaceId(id: string): boolean {
  return (PUBLIC_STORE_MARKETPLACE_IDS as readonly string[]).includes(id);
}
