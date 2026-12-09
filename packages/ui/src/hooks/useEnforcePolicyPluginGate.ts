import { useEffect } from "react";
import type { IServiceAccessor } from "@zcode/services";
import { logger } from "@/logger.js";
import { resolvePolicyBlockedPluginIds } from "@/lib/policyBlockedPlugins.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import { useZCodeStore } from "@/store/StoreProvider.js";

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
  // 必须订阅插件列表：这个 effect 依赖「插件当前是否启用」，而列表由设置页/输入框按需初始化。
  // 只读 getState() 且不把 plugins 放进依赖时，策略先于列表到达（启动即登录）会让 effect 空跑一次，
  // 之后列表落地也不会重跑，策略关闭的插件就一直保持启用——这正是「面板没了但插件还能用」的原因。
  const plugins = usePluginManagementStore((state) => state.plugins);

  useEffect(() => {
    if (!pluginManagementService) return;
    if (plugins.length === 0) return;
    const policyBlocked = resolvePolicyBlockedPluginIds({
      blockedPlugins,
      computerUseAllowed,
      browserUseAllowed,
    });
    for (const pluginId of policyBlocked) {
      const plugin = plugins.find((candidate) => candidate.id === pluginId);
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
  }, [blockedPlugins, browserUseAllowed, computerUseAllowed, pluginManagementService, plugins]);
}
