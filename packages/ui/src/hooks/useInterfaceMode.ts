import { useZCodeStoreWithDefault } from "@/store/StoreProvider.js";

/**
 * 当前是否办公档。
 *
 * 审查档已并入办公档，本判据现在与 `useIsFocusedMode()` 等价；保留它是因为各消费点
 * 的语义是「办公场景行为」（插件排序、主动推荐、办公问候语），直接换成收敛判据会
 * 抹掉这层意图。新增「收起编程界面」的分支请用 `useIsFocusedMode()`。
 */
export function useIsOfficeMode(): boolean {
  return useZCodeStoreWithDefault((state) => state.interfaceMode === "office", false);
}

/**
 * 收敛判据：收纳编程向 UI 的界面档。
 *
 * 审查档并入办公档后只剩办公档，本 hook 与 `useIsOfficeMode()` 取值相同；
 * 「隐藏编程向入口」的分支继续统一用本 hook，避免把办公场景独有的推荐排序
 * 误当成收敛判据。
 */
export function useIsFocusedMode(): boolean {
  return useZCodeStoreWithDefault((state) => state.interfaceMode === "office", false);
}
