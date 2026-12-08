import { useEffect } from "react";
import type { IServiceAccessor } from "@zcode/services";
import { logger } from "@/logger.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import { useZCodeStore } from "@/store/StoreProvider.js";

/** 受组织策略管辖的敏感插件。 */
const CUA_PLUGIN_ID = "computer-use@zcode-plugins-official";
const BROWSER_USE_PLUGIN_ID = "browser-use@zcode-plugins-official";

/**
 * 组织策略优先于用户偏好：策略关闭时强制停用对应插件。
 *
 * 两个来源：
 * - `computerUseAllowed` / `browserUseAllowed`：这两个敏感能力的独立开关；
 * - `blockedPlugins`：服务端按账号计算的不可用插件列表（内置与市场插件共用，
 *   管理员下架或按人开放都走这里）。
 *
 * 为什么必须主动停用而不是只隐藏入口：插件一旦保持启用，它的 MCP 会被注册、skill 会被
 * 加载，模型仍然能调用。隐藏只是 UI 层，不构成管控。
 *
 * 只关不打开：策略允许时不动用户自己的选择（用户可能本来就不想开）。
 */
export function useEnforcePolicyPluginGate(
  services: Pick<IServiceAccessor, "pluginManagementService">,
): void {
  const computerUseAllowed = useZCodeStore((state) => state.computerUseAllowed);
  const browserUseAllowed = useZCodeStore((state) => state.browserUseAllowed);
  const blockedPlugins = useZCodeStore((state) => state.blockedPlugins);
  const pluginManagementService = services.pluginManagementService;

  useEffect(() => {
    if (!pluginManagementService) return;
    const blocked = new Set(blockedPlugins);
    const targets: Array<[string, boolean]> = [
      [CUA_PLUGIN_ID, computerUseAllowed && !blocked.has(CUA_PLUGIN_ID)],
      [BROWSER_USE_PLUGIN_ID, browserUseAllowed && !blocked.has(BROWSER_USE_PLUGIN_ID)],
      // 服务端下架的插件：无论哪个能力开关，一律停用。
      ...[...blocked].map((pluginId): [string, boolean] => [pluginId, false]),
    ];
    for (const [pluginId, allowed] of targets) {
      if (allowed) continue;
      const plugin = usePluginManagementStore
        .getState()
        .plugins.find((candidate) => candidate.id === pluginId);
      // 未安装或已关闭：无需动作。
      if (!plugin || plugin.enabled !== true) continue;
      void usePluginManagementStore
        .getState()
        .setEnabled(pluginId, false, pluginManagementService)
        .catch((error: unknown) => {
          // 停用失败要可见：否则用户以为已关闭，插件实际仍在运行。
          logger.warn("[policy] 强制停用插件失败", {
            pluginId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
  }, [blockedPlugins, browserUseAllowed, computerUseAllowed, pluginManagementService]);
}
