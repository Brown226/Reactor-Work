import { useZCodeStoreWithDefault } from "@/store/StoreProvider.js";

/**
 * 当前账号的开发能力。
 *
 * `null` = 策略未就绪：展示层按办公账号处理（fail-closed）；本地独立使用由 Root 置 true。
 * 这是窗口唯一的能力来源，不再有用户可切换的「编程 / 办公」档位。
 */
export function useDevelopmentAllowed(): boolean | null {
  return useZCodeStoreWithDefault((state) => state.developmentAllowed, null);
}

/** 当前是否办公账号（没有开发能力）。策略未就绪时按办公账号处理。 */
export function useIsOfficeAccount(): boolean {
  return useDevelopmentAllowed() !== true;
}

/**
 * 收敛判据：办公账号隐藏终端 / Git / 命令详情 / diff 等开发向 UI。
 *
 * 保留旧名字是为了避免一次性改 20+ 个消费点；语义已从「用户选择的界面档」收敛为
 * 「账号是否具备开发能力」。新增分支请直接用 `useIsOfficeAccount()`。
 */
export function useIsFocusedMode(): boolean {
  return useIsOfficeAccount();
}

/**
 * 兼容旧调用点：办公账号的展示行为。
 *
 * 注意：办公内容（插件预览、审查卡、推荐池）现在对**所有账号**可见，不再由本 hook
 * 控制；只有问候语等确实按账号区分的文案才继续使用它。
 */
export function useIsOfficeMode(): boolean {
  return useIsOfficeAccount();
}
