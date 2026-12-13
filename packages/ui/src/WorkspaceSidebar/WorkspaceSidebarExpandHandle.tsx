import { ChevronRight } from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 收起态侧栏的展开手柄。
 *
 * 和 Octop 的 seam 控件一致：一条贴着侧栏右缘的窄命中带，鼠标进入才浮出胶囊按钮，
 * 提示里带快捷键。收起态不再依赖左上角 logo 才能展开，鼠标停在边缘也能一把拉开。
 */
export function WorkspaceSidebarExpandHandle({
  onExpand,
  shortcutLabel,
}: {
  onExpand: () => void;
  shortcutLabel?: string;
}) {
  const { intl } = useZCodeIntl();
  const label = intl.formatMessage({ id: "workspaceSidebar.expandNavigation" });

  return (
    <div
      data-testid="workspace-sidebar-expand-handle"
      // 命中带只占 12px，并按一半压在轨道上；胶囊本体 18×44，视觉上跨着接缝。
      className="group/seam absolute inset-y-0 z-30 flex w-3 -translate-x-1/2 items-center justify-center"
      style={{ left: "var(--workspace-sidebar-panel-width)" }}
    >
      <ControlHintTooltip title={label} shortcut={shortcutLabel} side="right">
        <button
          type="button"
          aria-label={label}
          aria-expanded={false}
          aria-controls="sidebar"
          onClick={onExpand}
          className="pointer-events-auto inline-flex h-11 w-[18px] items-center justify-center rounded-lg border border-border bg-background-alt text-foreground-subtle opacity-0 shadow-sm transition-[opacity,background-color,border-color,color] duration-150 hover:border-border-hover hover:bg-surface-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border-hover group-hover/seam:opacity-100 [app-region:no-drag]"
        >
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </button>
      </ControlHintTooltip>
    </div>
  );
}
