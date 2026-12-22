import type { UpgradeRepairContract } from "./contract.js";

/** Desktop Host 启动准备门禁中的标准调用：严格模式失败时停留启动错误页，可重试。 */
export function exampleRunUpgradeRepair(
  contract: UpgradeRepairContract,
): ReturnType<UpgradeRepairContract["runUpgradeRepairForCurrentScope"]> {
  return contract.runUpgradeRepairForCurrentScope({ throwOnError: true });
}
