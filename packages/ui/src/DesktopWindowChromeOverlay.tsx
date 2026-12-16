import { DesktopWindowControls } from "@/DesktopWindowControls.js";
import { WorkspaceHelpMenuButton } from "@/WorkspaceHelpMenuButton.js";

/**
 * 自绘窗口按钮的全局浮层。
 *
 * Windows/Linux 的窗口是无边框的，最小化/最大化/关闭由 renderer 绘制。
 * 常规工作区页面把它们放在 WorkspaceHeader 里；知识库、Agents 集群这类
 * 「整页自带导航」的视图不走 header，于是右上角会突然少掉窗口入口。
 * 这个浮层挂在 DesktopWindowFrame 上，只在没有 header 的整页视图出现，
 * 保证窗口按钮的位置和顺序始终一致。
 */
export function DesktopWindowChromeOverlay({ isDesktop = false }: { isDesktop?: boolean }) {
  return (
    <div
      data-testid="desktop-window-chrome-overlay"
      className="pointer-events-none fixed right-0 top-0 z-[300] hidden h-12 items-center justify-end pr-1 platform-windows-desktop:flex platform-linux-desktop:flex"
    >
      <div className="pointer-events-auto flex items-center gap-0.5 [app-region:no-drag]">
        <WorkspaceHelpMenuButton isDesktop={isDesktop} />
        <DesktopWindowControls />
      </div>
    </div>
  );
}
