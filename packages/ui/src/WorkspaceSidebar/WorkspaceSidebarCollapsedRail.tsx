import { Fragment, memo, type ReactNode } from "react";
import {
  Blocks,
  BookOpen,
  BotMessageSquare,
  Cable,
  CalendarClock,
  FolderOpen,
  Hash,
  ListTodo,
  MessageCirclePlus,
  User,
} from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { ProjectSidebarProps, ProjectSidebarView } from "@/project-sidebar/contract.js";
import { stageAtLeast } from "@zcode/shared";

/** 收起态只保留导航图标；与展开态 ProjectSidebarNavigation 保持同一组入口和顺序。 */
type CollapsedRailProps = Pick<
  ProjectSidebarProps,
  | "isWebRemoteControl"
  | "onOpenAutomations"
  | "automationsActive"
  | "onOpenPluginStore"
  | "pluginStoreActive"
  | "onOpenMarket"
  | "marketActive"
  | "onOpenBot"
  | "botActive"
  | "onOpenMySpace"
  | "mySpaceActive"
  | "onOpenKnowledge"
  | "knowledgeActive"
  | "user"
>;

interface RailNavItem {
  key: string;
  label: string;
  icon: ReactNode;
  active?: boolean;
  /** 在列表入口前画一条分隔线，避免和一级导航混在一起。 */
  dividerBefore?: boolean;
  onSelect: () => void;
}

// 收起态图标比展开态的 16px 明显大一档：56px 轨道里只有图标可读，20px 才顶得住。
const RAIL_ICON_CLASS = "size-5";

function RailNavButton({ label, icon, active, onSelect }: Omit<RailNavItem, "key">) {
  return (
    <ControlHintTooltip title={label} side="right">
      <button
        type="button"
        aria-label={label}
        aria-current={active ? "page" : undefined}
        onClick={onSelect}
        className={cn(
          // 40px 图标块在 56px 轨道里正好左右各留 8px，和展开态 264px 侧栏的首行缩进同一条线。
          "flex size-10 shrink-0 items-center justify-center rounded-[10px] text-foreground-subtle transition-colors [app-region:no-drag] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border-hover",
          active ? "bg-selected text-foreground" : "hover:bg-surface-hover hover:text-foreground",
        )}
      >
        {icon}
      </button>
    </ControlHintTooltip>
  );
}

function RailAvatar({ name, avatarUrl }: { name: string | null; avatarUrl?: string }) {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name ?? ""}
        className="size-7 rounded-full object-cover"
        draggable={false}
      />
    );
  }
  if (!name) {
    return (
      <span className="flex size-7 items-center justify-center rounded-full border border-border bg-background-alt text-foreground-subtle">
        <User className="size-3.5" />
      </span>
    );
  }
  return (
    <span className="flex size-7 items-center justify-center rounded-full border border-border bg-background-alt text-ui-xs font-semibold text-foreground">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * 桌面端侧栏的收起态。
 *
 * 与上游“把侧栏宽度压到 0/6px 再淡出”不同，这里的收起态是一条 56px 图标轨道：
 * 导航全部以图标呈现并带右侧提示，底部保留账户入口；品牌标继续由顶部浮层绘制。
 * 展开由 `WorkspaceSidebarExpandHandle` 贴在轨道右缘的胶囊按钮完成（对齐 Octop 的收起策略）。
 */
export const WorkspaceSidebarCollapsedRail = memo(function WorkspaceSidebarCollapsedRailComponent({
  props,
  onCreate,
  onOpenSettings,
  onExpand,
  onOpenView,
}: {
  props: CollapsedRailProps;
  onCreate: () => void;
  onOpenSettings: () => void;
  /** 轨道上「任务列表 / 分组」只负责把侧栏展开，具体内容仍由展开态承载。 */
  onExpand: () => void;
  onOpenView: (view: ProjectSidebarView) => void;
}) {
  const { intl } = useZCodeIntl();
  const settingsLabel = intl.formatMessage({ id: "settings.title" });
  const profileName = props.user?.displayName?.trim() || props.user?.username?.trim() || null;

  const items: RailNavItem[] = [
    {
      key: "new-task",
      label: intl.formatMessage({ id: "taskList.newThread" }),
      icon: <MessageCirclePlus className={RAIL_ICON_CLASS} />,
      onSelect: onCreate,
    },
  ];
  if (!props.isWebRemoteControl && props.onOpenAutomations) {
    items.push({
      key: "automations",
      label: intl.formatMessage({ id: "workspace.openScheduledSettings" }),
      icon: <CalendarClock className={RAIL_ICON_CLASS} />,
      active: props.automationsActive,
      onSelect: () => props.onOpenAutomations?.(),
    });
  }
  if (!props.isWebRemoteControl) {
    items.push({
      key: "plugin-store",
      label: intl.formatMessage({ id: "workspace.openPluginsSettings" }),
      icon: <Blocks className={RAIL_ICON_CLASS} />,
      active: props.pluginStoreActive,
      onSelect: () => props.onOpenPluginStore?.(),
    });
  }
  if (props.onOpenMarket) {
    items.push({
      key: "market",
      label: intl.formatMessage({
        id: stageAtLeast("2.1") ? "marketplace.title" : "marketplace.title.compact",
      }),
      icon: <Cable className={RAIL_ICON_CLASS} />,
      active: props.marketActive,
      onSelect: () => props.onOpenMarket?.(),
    });
  }
  if (props.onOpenKnowledge) {
    items.push({
      key: "knowledge",
      label: intl.formatMessage({ id: "workspaceHeader.knowledge" }),
      icon: <BookOpen className={RAIL_ICON_CLASS} />,
      active: props.knowledgeActive,
      onSelect: () => props.onOpenKnowledge?.(),
    });
  }
  if (props.onOpenMySpace) {
    items.push({
      key: "my-space",
      label: intl.formatMessage({ id: "workspaceHeader.mySpace" }),
      icon: <FolderOpen className={RAIL_ICON_CLASS} />,
      active: props.mySpaceActive,
      onSelect: () => props.onOpenMySpace?.(),
    });
  }
  if (!props.isWebRemoteControl && props.onOpenBot) {
    items.push({
      key: "agents-cluster",
      label: intl.formatMessage({ id: "bot.nav.title" }),
      icon: <BotMessageSquare className={RAIL_ICON_CLASS} />,
      active: props.botActive,
      onSelect: () => props.onOpenBot?.(),
    });
  }
  // 展开态里「任务列表」工具条和「分组」视图在收起后不该消失：
  // 轨道上给两个入口，点一下就把侧栏展开（分组入口同时切到分组视图）。
  items.push(
    {
      key: "task-list",
      label: intl.formatMessage({ id: "taskList.title" }),
      icon: <ListTodo className={RAIL_ICON_CLASS} />,
      dividerBefore: true,
      onSelect: onExpand,
    },
    {
      key: "grouped-view",
      label: intl.formatMessage({ id: "taskGroup.view" }),
      icon: <Hash className={RAIL_ICON_CLASS} />,
      onSelect: () => onOpenView("grouped"),
    },
  );

  return (
    <aside
      data-testid="workspace-sidebar-rail"
      className="flex h-full min-h-0 flex-col overflow-hidden border-r border-border/60 bg-sidebar"
    >
      {/* 顶部 48px 与展开态同高；品牌标仍由窗口左上角的顶部浮层绘制，轨道不重复画第二枚。 */}
      <div className="h-12 shrink-0 [app-region:drag]" aria-hidden="true" />

      <nav className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden px-1.5 py-1 scrollbar-hide">
        {items.map((item) => (
          <Fragment key={item.key}>
            {item.dividerBefore ? (
              <div
                aria-hidden="true"
                className="my-1 h-px w-8 shrink-0 rounded-full bg-border/60"
              />
            ) : null}
            <RailNavButton
              label={item.label}
              icon={item.icon}
              active={item.active}
              onSelect={item.onSelect}
            />
          </Fragment>
        ))}
      </nav>

      <div className="mt-auto flex shrink-0 items-center justify-center pb-3 pt-2">
        <ControlHintTooltip title={settingsLabel} side="right">
          <button
            type="button"
            aria-label={settingsLabel}
            onClick={onOpenSettings}
            className="flex size-9 items-center justify-center rounded-full [app-region:no-drag] transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border-hover"
          >
            <RailAvatar name={profileName} avatarUrl={props.user?.avatarUrl ?? undefined} />
          </button>
        </ControlHintTooltip>
      </div>
    </aside>
  );
});
