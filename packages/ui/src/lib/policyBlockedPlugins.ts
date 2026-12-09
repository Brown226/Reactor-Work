import { ZCODE_CUA_OFFICIAL_PLUGIN_ID } from "@zcode/shared";

/** 受组织策略独立开关管辖的两个敏感插件。 */
export const POLICY_BROWSER_USE_PLUGIN_ID = "browser-use@zcode-plugins-official";

/**
 * 服务端策略算出的「当前账号不可用插件」集合。
 *
 * 两个来源合并成同一个集合，调用方只需一次 `has()`：
 * - `blockedPlugins`：服务端按账号/下架状态算出的列表；
 * - `computerUseAllowed` / `browserUseAllowed`：两个敏感能力的独立开关，未授权时对应插件也算不可用。
 *
 * 为什么 UI 也要过滤而不只靠强制停用：停用是异步写盘动作，落地前列表会先显示出来；
 * 而且策略关闭后插件卡片仍可被点开重新启用。过滤是 UI 层的即时投影，执行侧另有独立门禁。
 */
export function resolvePolicyBlockedPluginIds(input: {
  blockedPlugins: readonly string[];
  computerUseAllowed: boolean;
  browserUseAllowed: boolean;
}): ReadonlySet<string> {
  const blocked = new Set(input.blockedPlugins);
  if (!input.computerUseAllowed) blocked.add(ZCODE_CUA_OFFICIAL_PLUGIN_ID);
  if (!input.browserUseAllowed) blocked.add(POLICY_BROWSER_USE_PLUGIN_ID);
  return blocked;
}
