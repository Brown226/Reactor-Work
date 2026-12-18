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
  // 审查与识图必需的文件能力三件套：默认启用并随安装包内置。
  "file-tools@zcode-plugins-official",
  "ocr-tools@zcode-plugins-official",
  "dwg-tools@zcode-plugins-official",
  // 2026-12-17：review-skills（综合审查技能）已下线，不再默认启用、不在市场露出。
  // 审查主干由 Agent 自身完成；标准引用核对在文档解析后自动触发 KnowledgeCheck。
  // 2026-12-09：obsidian / accounting-and-reporting / research / analytics /
  // visualize / zcode-mcp-app-dev 已从内置移出，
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
