import { SidebarTooltipProvider } from "@/ControlHintTooltip.js";
import type { IPlatformService, UpdateStatePayload } from "@zcode/shared";
import { cn } from "@/components/lib/utils.js";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  MessageCirclePlus,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { UpdateStatusButton } from "@/UpdateStatusButton.js";
import { DesktopTopOverlayActionButton } from "@/DesktopTopOverlayActionButton.js";
import {
  createWindowsCaptionControlsStyle,
  WINDOWS_CAPTION_CONTROLS_RIGHT_INSET_VAR,
} from "@/windowCaptionControls.js";

interface DesktopTopOverlayProps {
  workspaceAbsPath: string;
  isMacDesktop?: boolean;
  isMacFullscreen?: boolean;
  isWindowsDesktop?: boolean;
  isDesktop?: boolean;
  macWindowControlsLeftPaddingPx?: number;
  windowsWindowControlsRightPaddingPx?: number;
  isSidebarVisible: boolean;
  updateReadyVersion: string | null;
  updateState: UpdateStatePayload | null;
  toggleSidebarShortcutLabel: string;
  newTaskShortcutLabel: string;
  goBackShortcutLabel: string;
  goForwardShortcutLabel: string;
  canTaskNavBack: boolean;
  canTaskNavForward: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  showNewTaskButton?: boolean;
  appLogoUrl: string;
  platform: IPlatformService;
  onToggleSidebar: () => void;
  onCreateTask: () => void;
  onGoBack: () => void;
  onGoForward: () => void;
  hideTaskNavigationButtons?: boolean;
  newTaskDisabledReason?: string;
  /** Web Bot 视图：Bot 侧栏从 y=0 开始且 z-25，顶部浮层需抬到 z-30 才不被盖住。 */
  aboveBotSidebar?: boolean;
  /**
   * 侧栏收起成 56px 图标轨道时置 true：顶部只保留品牌标（点它展开侧栏），
   * 右侧的返回/前进/新建任务不再显示——轨道已经很窄，这三个入口属于展开态的工作区工具条。
   */
  railCollapsed?: boolean;
}

export function DesktopTopOverlay({
  workspaceAbsPath: _workspaceAbsPath,
  isMacDesktop,
  isMacFullscreen,
  isWindowsDesktop,
  isDesktop,
  macWindowControlsLeftPaddingPx,
  windowsWindowControlsRightPaddingPx,
  isSidebarVisible,
  updateReadyVersion,
  updateState,
  toggleSidebarShortcutLabel,
  newTaskShortcutLabel,
  goBackShortcutLabel,
  goForwardShortcutLabel,
  canTaskNavBack,
  canTaskNavForward,
  canGoBack: _canGoBack,
  canGoForward: _canGoForward,
  showNewTaskButton,
  appLogoUrl,
  platform,
  onToggleSidebar,
  onCreateTask,
  onGoBack,
  onGoForward,
  hideTaskNavigationButtons = false,
  newTaskDisabledReason,
  aboveBotSidebar = false,
  railCollapsed = false,
}: DesktopTopOverlayProps) {
  const { intl } = useZCodeIntl();
  const SidebarToggleIcon = isSidebarVisible ? PanelLeftClose : PanelLeftOpen;
  const isLinuxDesktop = Boolean(isDesktop && !isMacDesktop && !isWindowsDesktop);
  const usesCustomCaptionArea = isWindowsDesktop || isLinuxDesktop;
  const toggleSidebarTitle = intl.formatMessage({
    id: "workspaceSidebar.toggleSidebar",
  });
  const newTaskTitle = intl.formatMessage({ id: "sidebar.newTask" });
  const taskBackTitle = intl.formatMessage({ id: "taskNav.back" });
  const taskForwardTitle = intl.formatMessage({ id: "taskNav.forward" });
  const isNewTaskButtonVisible =
    (showNewTaskButton ?? !isSidebarVisible) && !railCollapsed;
  const macTopOverlayPaddingStyle =
    isMacDesktop && !isMacFullscreen && Number.isFinite(macWindowControlsLeftPaddingPx)
      ? { paddingLeft: `${Math.round(macWindowControlsLeftPaddingPx ?? 96)}px` }
      : undefined;
  const windowsTopOverlayPaddingStyle = isWindowsDesktop
    ? {
        ...createWindowsCaptionControlsStyle(windowsWindowControlsRightPaddingPx),
        paddingRight: WINDOWS_CAPTION_CONTROLS_RIGHT_INSET_VAR,
      }
    : undefined;
  const topOverlayWidthStyle =
    isSidebarVisible && !aboveBotSidebar
      ? { width: "var(--workspace-sidebar-panel-width)" }
      : undefined;

  return (
    <SidebarTooltipProvider>
      <div
        style={topOverlayWidthStyle}
        className={cn(
          "@container/topoverlayer pointer-events-none h-14 flex left-0 top-0 w-fit",
          // [睿核智伴本地定制] Web 的 Bot 视图里睿核智伴侧栏是覆盖式浮层，
          // 且 shell 带 overflow-hidden；浮层若继续 absolute 会被裁切/压住。
          // 这里在 Web Bot 视图改用 fixed，脱离外壳裁切；桌面端保持 absolute。
          aboveBotSidebar && !isDesktop ? "fixed" : "absolute",
          // Bot 视图下睿核智伴侧栏是覆盖式浮层（z-40），顶部按钮要压在它之上；
          // 设置层是 z-60，仍然高于这里。
          aboveBotSidebar ? "z-50" : "z-20",
          // 工具组计入各平台顶部留白和 1px 边框，与 Header 中心线对齐。
          usesCustomCaptionArea && "mt-px",
          isWindowsDesktop ? "top-1.5" : isLinuxDesktop && "top-1",
        )}
      >
        <div
          style={{
            ...macTopOverlayPaddingStyle,
            ...windowsTopOverlayPaddingStyle,
          }}
          className={cn(
            "flex items-center",
            isMacDesktop && "h-14",
            usesCustomCaptionArea && "h-12",
            // Windows/Linux 工具组计入 4px 外沿留白和 1px 边框，较 8px 左边距右移 5px。
            usesCustomCaptionArea && "pl-3 ml-px",
            isMacDesktop &&
              (isMacFullscreen ? (!isSidebarVisible ? "pl-5 pt-1" : "pl-3 pt-1") : "pt-1"),
          )}
        >
          <div
            className={cn(
              // 顶部浮层按钮虽然单个按钮打了 no-drag，但外层容器本身仍悬在窗口标题区上方。
              // Electron 在这类覆盖层上会优先按父级命中拖拽区域，导致点击被窗口拖动吞掉。
              // 这里把整块交互容器一起标成 no-drag，确保展开/收起和新建 task 都能稳定点击。
              "pointer-events-auto flex items-center gap-1 shrink-0 [app-region:no-drag]",
            )}
          >
            {usesCustomCaptionArea && (
              <DesktopTopOverlayActionButton
                title={toggleSidebarTitle}
                shortcut={toggleSidebarShortcutLabel}
                ariaLabel={toggleSidebarTitle}
                testId="desktop-top-logo-sidebar-toggle"
                buttonClassName="group relative overflow-hidden rounded-lg"
                onClick={onToggleSidebar}
              >
                <img
                  data-desktop-logo-visual
                  src={appLogoUrl}
                  alt="睿核智伴"
                  className="size-5 rounded-[22%] transition-opacity duration-150 group-hover:opacity-0 group-focus-visible:opacity-0"
                  draggable={false}
                />
                <SidebarToggleIcon className="absolute inset-0 m-auto size-4 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100" />
              </DesktopTopOverlayActionButton>
            )}

            {isMacDesktop && (
              <DesktopTopOverlayActionButton
                title={toggleSidebarTitle}
                shortcut={toggleSidebarShortcutLabel}
                ariaLabel={toggleSidebarTitle}
                onClick={onToggleSidebar}
              >
                <SidebarToggleIcon className="size-4" />
              </DesktopTopOverlayActionButton>
            )}

            {/* Web 宿主：收起/展开侧栏的唯一入口。
                之前只在 Windows/Linux 自定义标题区和 macOS 分支里渲染，Web 端两个条件都不满足，
                这个位置就是空的——Web 又没有标题栏按钮和快捷键提示，等于完全没有入口。 */}
            {!isDesktop && (
              <DesktopTopOverlayActionButton
                title={toggleSidebarTitle}
                shortcut={toggleSidebarShortcutLabel}
                ariaLabel={toggleSidebarTitle}
                testId="web-sidebar-toggle"
                onClick={onToggleSidebar}
              >
                <SidebarToggleIcon className="size-4" />
              </DesktopTopOverlayActionButton>
            )}

            {/* 远程控制移动端左上角空间有限，任务前进/后退在这里会与主操作拥挤重叠。
                收起成图标轨道时同理：轨道里只留品牌标，返回/前进不再占位。*/}
            {hideTaskNavigationButtons || railCollapsed ? null : (
              <>
                <DesktopTopOverlayActionButton
                  title={taskBackTitle}
                  shortcut={goBackShortcutLabel}
                  ariaLabel={taskBackTitle}
                  testId="desktop-top-nav-back"
                  disabled={!canTaskNavBack}
                  onClick={onGoBack}
                >
                  <ArrowLeftIcon className="size-4" />
                </DesktopTopOverlayActionButton>
                <DesktopTopOverlayActionButton
                  title={taskForwardTitle}
                  shortcut={goForwardShortcutLabel}
                  ariaLabel={taskForwardTitle}
                  disabled={!canTaskNavForward}
                  onClick={onGoForward}
                >
                  <ArrowRightIcon className="size-4" />
                </DesktopTopOverlayActionButton>
              </>
            )}

            <div
              aria-hidden={!isNewTaskButtonVisible}
              className={cn(
                // 宽度动画会在侧栏已收敛后继续触发布局，完整视图也受影响；这里只淡入淡出。
                "inline-flex overflow-hidden transition-opacity duration-300 ease-out",
                isNewTaskButtonVisible ? "w-7 opacity-100" : "pointer-events-none w-0 opacity-0",
              )}
            >
              <DesktopTopOverlayActionButton
                title={newTaskDisabledReason ?? newTaskTitle}
                shortcut={newTaskShortcutLabel}
                ariaLabel={newTaskTitle}
                disabled={Boolean(newTaskDisabledReason)}
                onClick={onCreateTask}
              >
                <MessageCirclePlus className="size-4" />
              </DesktopTopOverlayActionButton>
            </div>

            {/* <div className="flex items-center [app-region:no-drag]"> */}
            {/* 侧栏收起后，更新按钮之前会跟着“展开态的容器宽度阈值”一起被隐藏。
                  但收起态本身已经改成把操作集中到顶部浮层里，如果这里还继续依赖侧栏宽度判断，
                  用户就会在最需要全局入口的时候反而看不到更新按钮。
                  所以展开态继续走容器查询，收起态则强制显示。 */}
            <UpdateStatusButton
              platform={platform}
              version={updateReadyVersion}
              updateState={updateState}
              isMacDesktop={isMacDesktop}
              isWindowsDesktop={isWindowsDesktop}
            />
            {/* </div> */}
          </div>
        </div>
      </div>
    </SidebarTooltipProvider>
  );
}
