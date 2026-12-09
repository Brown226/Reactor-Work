import { join } from "node:path";
import type { AgentRuntimeConfig } from "@zcode/core";
import type { PluginLoadOutcome } from "@zcode/contracts";
import {
  OFFICIAL_BROWSER_USE_PLUGIN_ID,
  OFFICIAL_CUA_PLUGIN_ID,
} from "./official-plugin-definitions.js";

export type RuntimeFeaturesConfig = NonNullable<AgentRuntimeConfig["runtimeFeatures"]>;

export function resolvePluginRuntimeFeatures(
  pluginOutcome: Pick<PluginLoadOutcome, "plugins">,
): RuntimeFeaturesConfig {
  const browserUsePlugin = pluginOutcome.plugins.find(
    (plugin) => plugin.id === OFFICIAL_BROWSER_USE_PLUGIN_ID && plugin.enabled,
  );
  const cuaPlugin = pluginOutcome.plugins.find(
    (plugin) => plugin.id === OFFICIAL_CUA_PLUGIN_ID && plugin.enabled,
  );
  if (!browserUsePlugin && !cuaPlugin) {
    return {};
  }
  return {
    // Node REPL 已迁到真实 MCP server；这里仅启用 BrowserControlPort 注入，不再注册 core 裸 js*。
    ...(browserUsePlugin ? { browserUse: true } : {}),
    ...(browserUsePlugin
      ? { browserDocumentationRoot: join(browserUsePlugin.rootPath, "docs") }
      : {}),
    // CUA 与 Browser Use 共用同一个无状态 node_repl MCP server；这里只记录 CUA
    // SDK 是否需要由 bootstrap 注入 broker。不要设置 nodeRepl：那个字段会重新注册
    // 已迁移前的 core 裸 js 工具，导致 MCP 与 core 重复投影。
    ...(cuaPlugin ? { computerUse: true } : {}),
  };
}

/**
 * 组织策略对两个敏感能力的否决：策略存在且未授权时，即便插件仍是启用态也不暴露该能力。
 *
 * 为什么执行侧要独立收口：插件强制停用（`useEnforcePolicyPluginGate`）是 UI 侧异步写盘动作，
 * agent 进程启动时那份 config 可能还没改过来。只按 `plugin.enabled` 判断，就会出现
 * 「管理台已关闭电脑控制、设置面板也没了，但插件仍显示且能力仍可用」。
 *
 * `policy === null` = 本地独立使用 / 未登录，原值返回，本地行为不变。
 */
export function applyDesktopPolicyToRuntimeFeatures(
  features: RuntimeFeaturesConfig,
  policy: { browserUseAllowed?: boolean; computerUseAllowed?: boolean } | null,
): RuntimeFeaturesConfig {
  if (!policy) return features;
  const browserAllowed = policy.browserUseAllowed === true;
  const computerAllowed = policy.computerUseAllowed === true;
  if (browserAllowed && computerAllowed) return features;
  const { browserUse, browserDocumentationRoot, computerUse, ...rest } = features;
  return {
    ...rest,
    ...(browserAllowed && browserUse
      ? { browserUse, ...(browserDocumentationRoot ? { browserDocumentationRoot } : {}) }
      : {}),
    ...(computerAllowed && computerUse ? { computerUse } : {}),
  };
}
