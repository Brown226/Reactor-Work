/**
 * Reactor 定制红线检查。
 *
 * 为什么需要：整包吸收上游时，本地定制极易被上游同名文件静默覆盖——编译器不会报错，
 * 只有线上跑起来才会以「数据落到别的目录」「登录页回来了」「标签全没了」的形式暴露。
 * 每一条都对应一次真实事故，检查失败时按提示恢复实现，不要改检查。
 *
 * 用法：node scripts/check-reactor-invariants.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(path) {
  const full = join(ROOT, path);
  if (!existsSync(full)) return null;
  return readFileSync(full, "utf8");
}

/**
 * 每条：name / file / test(content) / hint（怎么恢复）
 */
const INVARIANTS = [
  {
    name: "数据根目录使用 USER_DATA_DIR_NAME（红线：不能丢用户数据落点）",
    file: "packages/services/src/paths.ts",
    test: (s) => {
      // 只检查函数体里的实际 return 语句，注释里出现 ".zcode" 不算违规。
      const match = s.match(/export function getZCodeDataRootDir\(\)[^{]*\{([\s\S]*?)\n\}/);
      if (!match) return false;
      const body = match[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      return body.includes("USER_DATA_DIR_NAME") && !body.includes('".zcode"');
    },
    hint: 'getZCodeDataRootDir() 必须 return join(getDataBaseDir(), USER_DATA_DIR_NAME)，不能硬编码 ".zcode"。',
  },
  {
    name: "USER_DATA_DIR_NAME 常量为 .reactor",
    file: "packages/shared/src/user-data-dir.ts",
    test: (s) => /USER_DATA_DIR_NAME\s*=\s*"\.reactor"/.test(s),
    hint: 'export const USER_DATA_DIR_NAME = ".reactor";',
  },
  {
    name: "CLI 用户配置默认目录走 USER_DATA_DIR_NAME（~/.reactor/cli）",
    file: "apps/zcode-cli/packages/adapters/src/config/file-config.adapter.ts",
    test: (s) => s.includes("const DEFAULT_BASE_DIR = `~/${USER_DATA_DIR_NAME}/cli`;"),
    hint: 'DEFAULT_BASE_DIR 必须为 `~/${USER_DATA_DIR_NAME}/cli`，不能退回 "~/.zcode/cli"。',
  },
  {
    name: "用户级技能/命令根按 scope 使用 USER_DATA_DIR_NAME",
    file: "apps/zcode-cli/packages/adapters/src/skills/roots.ts",
    test: (s) => s.includes('const zcodeDir = scope === "user" ? USER_DATA_DIR_NAME : ZCODE_DIR;'),
    hint: "skills/roots.ts 用户级根用 USER_DATA_DIR_NAME，工作区级保持 .zcode。",
  },
  {
    name: "用户级命令根按 scope 使用 USER_DATA_DIR_NAME",
    file: "apps/zcode-cli/packages/adapters/src/commands/roots.ts",
    test: (s) => s.includes('const zcodeDir = scope === "user" ? USER_DATA_DIR_NAME : ZCODE_DIR;'),
    hint: "commands/roots.ts 用户级根用 USER_DATA_DIR_NAME，工作区级保持 .zcode。",
  },
  {
    name: "个性化 AGENTS.md 使用 USER_DATA_DIR_NAME",
    file: "packages/services/src/paths.ts",
    test: (s) => {
      const match = s.match(/export function getAgentUserInstructionsFilePath[\s\S]*?\n\}/);
      if (!match) return false;
      const body = match[0].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      return body.includes("USER_DATA_DIR_NAME") && !body.includes('".zcode"');
    },
    hint: "getAgentUserInstructionsFilePath 必须 join(home, USER_DATA_DIR_NAME, 'AGENTS.md')。",
  },
  {
    name: "用户 MCP 目录描述符使用 USER_DATA_DIR_NAME",
    file: "packages/services/src/mcp-sync/mcpSyncService.ts",
    test: (s) => s.includes("userConfigDirSegments: [USER_DATA_DIR_NAME, \"cli\"]"),
    hint: "mcpSyncService 用户配置目录必须是 [USER_DATA_DIR_NAME, 'cli']，工作区仍是 ['.zcode']。",
  },
  {
    name: "Desktop 用户 MCP 目录描述符使用 USER_DATA_DIR_NAME",
    file: "packages/desktop/src/main/mcpUserDirectory/index.ts",
    test: (s) => s.includes("userConfigDirSegments: [USER_DATA_DIR_NAME, \"cli\"]"),
    hint: "mcpUserDirectory 用户配置目录必须是 [USER_DATA_DIR_NAME, 'cli']，工作区仍是 ['.zcode']。",
  },
  {
    name: "本地使用证据默认会话库路径使用 USER_DATA_DIR_NAME",
    file: "packages/services/src/onboarding/localUsageEvidence.ts",
    test: (s) => s.includes("const DEFAULT_SESSION_DB_PATH = `~/${USER_DATA_DIR_NAME}/cli/db/db.sqlite`;"),
    hint: "DEFAULT_SESSION_DB_PATH 必须跟随 USER_DATA_DIR_NAME。",
  },
  {
    name: "受管 worktree 根目录使用 USER_DATA_DIR_NAME",
    file: "packages/shared/src/managed-worktree/layout.ts",
    test: (s) => s.includes("[USER_DATA_DIR_NAME, \"worktrees\"]"),
    hint: "MANAGED_WORKTREE_HOME_SEGMENTS 必须为 [USER_DATA_DIR_NAME, 'worktrees']。",
  },
  {
    name: "数据作用域函数存在（企业多用户隔离）",
    file: "packages/services/src/paths.ts",
    test: (s) => ["getZCodeDataScope", "getZCodeDataScopeMarkerFilePath", "getZCodeUserScopedDataRootDir"].every((n) => s.includes(n)),
    hint: "补齐 getZCodeDataScope / getZCodeDataScopeMarkerFilePath / getZCodeUserScopedDataRootDir。",
  },
  {
    name: "免登录门禁关闭（本机无身份服务）",
    file: "packages/ui/src/lib/rootStartupGate.ts",
    test: (s) => {
      const idx = s.indexOf("shouldEnableProviderAvailabilityLoginEntryGuard");
      if (idx < 0) return false;
      const body = s.slice(idx, idx + 800);
      return /return false/.test(body);
    },
    hint: "shouldEnableProviderAvailabilityLoginEntryGuard 必须 return false（跳过启动身份门禁）。",
  },
  {
    name: "界面模式三档（办公/编程/审查）",
    file: "packages/ui/src/lib/interfaceMode.ts",
    test: (s) => s.includes('"office"') && s.includes('"coding"') && s.includes('"review"'),
    hint: 'export type InterfaceMode = "office" | "coding" | "review";',
  },
  {
    name: "isFocusedMode 收敛办公+审查",
    file: "packages/ui/src/hooks/useInterfaceMode.ts",
    test: (s) => {
      const idx = s.indexOf("useIsFocusedMode");
      if (idx < 0) return false;
      const body = s.slice(idx, idx + 600);
      return body.includes("review");
    },
    hint: "useIsFocusedMode 必须同时覆盖 office 与 review（审查档也要隐藏编程向 UI）。",
  },
  {
    name: "accessor 保留三个企业服务（可选）",
    file: "packages/services/src/accessor.ts",
    test: (s) =>
      ["reactorServerService?", "serverSkillSyncService?", "serverAgentSyncService?"].every((n) => s.includes(n)),
    hint: "IServiceAccessor 必须保留 reactorServerService? / serverSkillSyncService? / serverAgentSyncService?。",
  },
  {
    name: "企业服务通道存在",
    file: "packages/shared/src/channels.ts",
    test: (s) => ["ReactorServer", "ServerSkillSync", "ServerAgentSync"].every((n) => s.includes(n)),
    hint: "ServiceChannels 必须包含 ReactorServer / ServerSkillSync / ServerAgentSync。",
  },
  {
    name: "Markdown 导出通道存在",
    file: "packages/shared/src/channels.ts",
    test: (s) => s.includes("MarkdownExport") && s.includes("AboutVersionTap"),
    hint: "PlatformChannels 必须包含 MarkdownExport 与 AboutVersionTap / DevModeUnlock*。",
  },
  {
    name: "远程工作区本地项目根目录名",
    file: "packages/shared/src/web-remote-relay/domain/webRemoteControlActions.ts",
    test: (s) => /WEB_REMOTE_CONTROL_LOCAL_PROJECT_ROOT_DIR\s*=\s*"ZCodeProject"/.test(s),
    hint: 'export const WEB_REMOTE_CONTROL_LOCAL_PROJECT_ROOT_DIR = "ZCodeProject";',
  },
  {
    name: "产品文档入口走服务端策略（不硬编码官方站）",
    file: "packages/ui/src/lib/productDocs.ts",
    test: (s) => s.includes("resolveProductDocsUrl") && !s.includes("zcode.z.ai/docs"),
    hint: "resolveProductDocsUrl 必须只从服务端策略取值，不得硬编码官方文档地址。",
  },
  {
    name: "企业登录页组件存在",
    file: "packages/ui/src/EnterpriseLoginScreen.tsx",
    test: (s) => s !== null && s.includes("EnterpriseLoginScreen"),
    hint: "恢复 EnterpriseLoginScreen.tsx（企业账号登录入口）。",
  },
  {
    name: "企业账号设置分区存在",
    file: "packages/ui/src/settings/account/AccountSection.tsx",
    test: (s) => s !== null && s.includes("settings.account"),
    hint: "恢复 settings/account 分区，并在 userActionTraceCatalog 注册 settings.account 动作。",
  },
  {
    name: "强制改密门禁存在",
    file: "packages/ui/src/settings/account/ForcePasswordChangeDialog.tsx",
    test: (s) => s !== null,
    hint: "恢复 ForcePasswordChangeDialog.tsx（初始密码必须改过一次才放行）。",
  },
  {
    name: "背景壁纸主题切片",
    file: "packages/ui/src/store/backgroundThemeState.ts",
    test: (s) => s !== null && s.includes("createBackgroundThemeStoreActions"),
    hint: "恢复 store/backgroundThemeState.ts 与 store/accentColorState.ts 并装配进 store/index.ts。",
  },

  // ── 自建插件注册红线（2026-11-12 上游同步事故后补）────────────────────────
  // 事故：`2c0fc9dd` 用「上游为基准」整块覆盖时，把本地自建插件的注册条目全部删掉。
  // 它们 100% 是 fork 自有，上游 b95ebaff 里根本没有这些目录，却被当成杂质扫掉。
  // 症状：图纸解析 / 扫描件识别 / 文件审查在插件市场和运行期一起消失，
  // 而 tsc、lint、vite build 全都不报错。
  // 判定标准是 3-way：「上游没动、本地动了」= 真定制；
  // **不能**按「上游有没有这个文件」判断，否则每次同步都会再丢一次。
  //
  // 2026-12-18：file-tools / ocr-tools / dwg-tools 因审查与识图必需，恢复随安装包内置与默认启用。
  // 其余（accounting-and-reporting / research / analytics / obsidian / visualize / zcode-mcp-app-dev）
  // 仍由企业服务端 reactor-plugins 市场分发。
  {
    name: "自建插件在官方插件注册表里（review-skills）",
    file: "apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts",
    test: (s) => s !== null && new RegExp(`name:\\s*"review-skills"`).test(s),
    hint:
      "从 dbc38d7d 取回 review-skills 的定义块插进 OFFICIAL_PLUGIN_DEFINITIONS。" +
      "它上游不存在，整包同步会静默删掉；每次同步上游后必须跑本检查。" +
      "草稿区审查快捷卡片按技能名硬绑定它，删掉会让卡片点了没有技能可用。",
  },
  {
    name: "审查与识图必需工具插件保持内置注册（file-tools/ocr-tools/dwg-tools）",
    file: "apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts",
    test: (s) =>
      s !== null &&
      ["file-tools", "ocr-tools", "dwg-tools"].every((n) =>
        new RegExp(`name:\\s*"${n}"`).test(s),
      ),
    hint: "恢复 file-tools / ocr-tools / dwg-tools 的官方插件定义块，审查与识图必需。",
  },
  {
    name: "移出的自建插件不得回到内置注册表（防回滚）",
    file: "apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts",
    test: (s) =>
      s !== null &&
      [
        "accounting-and-reporting",
        "research",
        "analytics",
        "obsidian",
        "visualize",
      ].every((n) => !new RegExp(`name:\\s*"${n}"`).test(s)),
    hint:
      "这些插件 2026-12-09 起由企业服务端市场分发，不应再出现在内置注册表里。" +
      "若确实要恢复内置，先确认服务端市场里同名插件已下架，否则客户端会显示两张同名卡。",
  },
  {
    name: "自建插件在远端资产合同里（server/remote/zcodeAgentOfficialPluginAssets.ts）",
    file: "packages/server/src/remote/zcodeAgentOfficialPluginAssets.ts",
    test: (s) => s !== null && s.includes("review-skills-plugin"),
    hint:
      "补回 REMOTE_AGENT_OFFICIAL_PLUGIN_PACKAGE_NAMES 与 REQUIRED_RELATIVE_PATHS 里的 review-skills-plugin。",
  },
  {
    name: "自建插件在 SEA 资源清单里（cli/scripts/sea-official-plugin-assets.mjs）",
    file: "apps/zcode-cli/packages/cli/scripts/sea-official-plugin-assets.mjs",
    test: (s) => s !== null && new RegExp(`name:\\s*"review-skills"`).test(s),
    hint: "补回 officialSeaPlugins 里的 review-skills 条目。",
  },
  {
    name: "自建插件在桌面打包 stage 清单里（prepare-agent-node-bundle.mjs）",
    file: "packages/desktop/scripts/prepare-agent-node-bundle.mjs",
    test: (s) => s !== null && s.includes("review-skills-plugin"),
    hint:
      "补回 officialPluginPackages 里的 review-skills-plugin。" +
      "上游已把本文件从「展开 CONTENT_PLUGIN_SEED_ENTRIES」改成显式清单。",
  },
  {
    name: "声明了 assets 的插件必须真收到资产文件（seed 守卫存在）",
    file: "apps/zcode-cli/packages/bootstrap/src/app/bundled-plugins.ts",
    test: (s) => s !== null && s.includes("hasDeclaredAssetsButNoFiles"),
    hint:
      "恢复 hasDeclaredAssetsButNoFiles 与 missingAssetFiles 门禁：声明 runtimeTopLevelPaths 却收不到文件时，" +
      "必须按残缺处理并降级，不能写出「seed 成功但缺引擎」的缓存（症状是运行期报未找到原生资产，且永不自愈）。",
  },
];

let failed = 0;
const lines = [];
for (const inv of INVARIANTS) {
  const content = read(inv.file);
  const ok = content !== null && inv.test(content);
  if (!ok) failed += 1;
  lines.push(`${ok ? "OK  " : "FAIL"} ${inv.name}`);
  if (!ok) {
    lines.push(`      文件: ${inv.file}`);
    lines.push(`      恢复: ${inv.hint}`);
  }
}

console.log(lines.join("\n"));
console.log(`\n${INVARIANTS.length - failed}/${INVARIANTS.length} 项通过`);
if (failed > 0) {
  console.error(`\n有 ${failed} 项定制红线被覆盖，请按上面的提示恢复实现，不要改检查。`);
  process.exit(1);
}
