/* oxlint-disable eslint(max-lines) -- 「+」菜单集中收口顶层行序、四组候选子面板与定位逻辑；拆开会让行序与键盘导航分裂。 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import type { EditorState } from "lexical";
import { stageAtLeast, type EngineeringCapability } from "@zcode/shared";
import {
  Bot,
  CheckIcon,
  ChevronRightIcon,
  GoalIcon,
  LightbulbIcon,
  PaperclipIcon,
  Plug,
  PlusIcon,
  PuzzleIcon,
  SearchIcon,
  Sparkles,
  WandSparkles,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { buildSlashApplyMentionPayload } from "@/lib/slashApplyMentionPayload.js";
import { useSlashCommands } from "@/hooks/useSlashCommands.js";
import { normalizeSlashCommandValue } from "@/slashCommandHelpers.js";
import type { LexicalChatInputHandle } from "@/LexicalChatInput.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { MentionPanel, type MentionPanelSection } from "@/mentions/components/MentionPanel.js";
import { PluginMentionOptionContent } from "@/mentions/components/PluginMentionOptionContent.js";
import type { MentionItem } from "@/mentions/mentionTypes.js";
import { buildSubagentMentionMarkdown } from "@/mentions/mentionMarkdown.js";
import { PluginIcon } from "@/components/PluginIcon.js";
import { resolveOfficialPluginIdByName } from "@/lib/pluginIconSource.js";
import { ExpertAvatar } from "@/marketplace/ExpertAvatar.js";
import { usePluginsMentionProvider } from "@/mentions/providers/pluginsMentionProvider.js";
import { useSkillsMentionProvider } from "@/mentions/providers/skillsMentionProvider.js";
import { useChatViewActiveTaskProvider } from "@/v4/activeTaskProvider.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useInstalledExperts } from "@/hooks/useServerAgentSync.js";
import { ConnectorIcon } from "@/components/connectorIcons.js";
import { logger } from "@/logger.js";

/**
 * 「添加」分区里紧随附件之后的命令快捷项，选中即插入与 `/` 面板相同的命令标签。
 * 两者都只在消息开头解析/展开，所以只对严格空草稿提供。
 */
const QUICK_COMMANDS = {
  goal: { id: "add-goal", labelId: "chat.goalBanner.label", Icon: GoalIcon },
  workflow: { id: "add-workflow", labelId: "chat.composer.addWorkflow", Icon: Workflow },
} as const;
type QuickCommand = keyof typeof QUICK_COMMANDS;

/**
 * 分组行：点击 / 悬停后在右侧展开带搜索的子面板。
 *
 * 候选数据完全复用 `@` 面板的 mention provider（插件、技能、子智能体），
 * 选中后走同一条 `insertMention` 通道，保证两处插入的 canonical 载体一致。
 */
const GROUP_ROWS = {
  experts: { id: "open-experts", Icon: Bot },
  skills: { id: "open-skills", Icon: Sparkles },
  plugins: { id: "open-plugins", Icon: PuzzleIcon },
  connectors: { id: "open-connectors", Icon: Plug },
} as const;
type ActionGroup = keyof typeof GROUP_ROWS;

interface ActionMenuGroupRow {
  id: ActionGroup;
  optionId: string;
  label: string;
  Icon: LucideIcon;
}

/** 顶层动作行；键盘导航、渲染与点击共用同一份顺序。 */
type ActionMenuRow =
  | { kind: "attachment" }
  | { kind: "command"; command: QuickCommand }
  | { kind: "plan" }
  | { kind: "group"; row: ActionMenuGroupRow };

const SUBMENU_GAP = 8;
const SUBMENU_MARGIN = 8;
const SUBMENU_WIDTH = 320;

function measureSubmenuBox(panel: HTMLElement | null, rowId: string): ActionSubmenuBox | null {
  if (!panel) return null;
  const row = panel.querySelector<HTMLElement>(`[data-option-id="${rowId}"]`);
  if (!row) return null;
  const panelRect = panel.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const width = Math.min(SUBMENU_WIDTH, window.innerWidth - SUBMENU_MARGIN * 2);
  const fitsRight = panelRect.right + SUBMENU_GAP + width <= window.innerWidth - SUBMENU_MARGIN;
  const fitsLeft = panelRect.left - SUBMENU_GAP - width >= SUBMENU_MARGIN;
  if (!fitsRight && !fitsLeft) {
    // 窄视口没有侧向空间：子面板盖住顶层清单，等同下钻，避免横向溢出。
    return {
      left: 0,
      top: 0,
      width,
      maxHeight: Math.max(160, window.innerHeight - panelRect.top - SUBMENU_MARGIN * 2),
    };
  }
  const maxTop = window.innerHeight - panelRect.top - 160;
  const top = Math.max(0, Math.min(rowRect.top - panelRect.top, maxTop));
  return {
    left: fitsRight ? panelRect.width + SUBMENU_GAP : -SUBMENU_GAP - width,
    top,
    width,
    maxHeight: Math.max(160, window.innerHeight - panelRect.top - top - SUBMENU_MARGIN),
  };
}

interface ActionSubmenuEntry {
  id: string;
  label: string;
  description: string;
  /** 行内富内容（图标 + 名称 + 描述）；缺省时 MentionPanel 用 label/description 两行排版。 */
  content?: ReactNode;
  disabled?: boolean;
}

/** 子面板相对顶层菜单内容框的定位；窄视口下退化为覆盖顶层清单。 */
interface ActionSubmenuBox {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

/** 子面板行的单行富文本：图标 + 名称 + 描述，与 @ 面板的技能行同一排版。 */
function ActionSubmenuRowContent({
  icon,
  label,
  description,
}: {
  icon: ReactNode;
  label: string;
  description: string;
}) {
  return (
    <span className="min-w-0 flex flex-1 items-center gap-2">
      {icon}
      <span className="shrink-0 whitespace-nowrap text-ui-base font-medium text-foreground">
        {label}
      </span>
      <span className="min-w-0 truncate text-ui-xs text-foreground-subtlest">{description}</span>
    </span>
  );
}

/**
 * 分组子面板：搜索框 + 候选列表 + 键盘选择。
 *
 * 候选仍走 MentionPanel（已有虚拟化列表、`data-option-id` 与选中/悬停样式），
 * 这里只加一个固定的搜索头，并在最外层接管方向键 / Enter / Escape，
 * 避免搜索框里的按键被顶层菜单的键盘导航截走。
 */
function ActionSubmenu({
  box,
  emptyText,
  entries,
  inputRef,
  loading,
  loadingText,
  onClose,
  onPick,
  onQueryChange,
  onSelectedIndexChange,
  query,
  searchPlaceholder,
  sectionId,
  selectedIndex,
  title,
  triggerId,
}: {
  box: ActionSubmenuBox;
  emptyText: string;
  entries: readonly ActionSubmenuEntry[];
  inputRef: RefObject<HTMLInputElement | null>;
  loading: boolean;
  loadingText: string;
  onClose: () => void;
  onPick: (index: number) => void;
  onQueryChange: (query: string) => void;
  onSelectedIndexChange: (index: number) => void;
  query: string;
  searchPlaceholder: string;
  /** 候选分组 id（与 @ 面板同名），保留 `data-section-id` 的可观测性。 */
  sectionId: string;
  selectedIndex: number;
  title: string;
  triggerId: string;
}) {
  const section: MentionPanelSection = {
    id: sectionId,
    title,
    emptyText,
    loading,
    loadingText,
    options: entries.map((entry) => ({
      id: entry.id,
      label: entry.label,
      description: entry.description,
      ...(entry.content ? { content: entry.content } : {}),
      ...(entry.disabled ? { disabled: true } : {}),
    })),
  };

  const moveSelection = useCallback(
    (delta: 1 | -1) => {
      if (entries.length === 0) return;
      for (let step = 1; step <= entries.length; step += 1) {
        const next = (selectedIndex + delta * step + entries.length) % entries.length;
        if (!entries[next]?.disabled) {
          onSelectedIndexChange(next);
          return;
        }
      }
    },
    [entries, onSelectedIndexChange, selectedIndex],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      moveSelection(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      onPick(selectedIndex);
    }
  };

  return (
    <div
      className="absolute z-10"
      data-testid="chat-action-submenu"
      onKeyDown={handleKeyDown}
      style={{ left: box.left, top: box.top, width: box.width }}
    >
      <MentionPanel
        description=""
        emptyText={emptyText}
        hasActiveQuery={query.trim().length > 0}
        header={
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-foreground-subtlest" />
            <input
              ref={inputRef}
              aria-label={searchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-ui-base text-foreground outline-none placeholder:text-foreground-subtlest"
              data-testid="chat-action-submenu-search"
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={searchPlaceholder}
              type="text"
              value={query}
            />
          </div>
        }
        listMaxHeight={`${Math.max(96, box.maxHeight - 48)}px`}
        onSelect={onPick}
        sections={[section]}
        selectedIndex={selectedIndex}
        title={title}
        trigger={triggerId}
      />
    </div>
  );
}

export function ChatPromptActionMenu({
  actionMenuTitle,
  attachmentAction,
  disabled,
  disabledReason,
  inputApiRef,
  workspacePath,
  workspaceIdentity,
  sessionId,
  container,
  showPlugins,
  excludedSlashCommandNames,
  connectorSelectedServer,
  onConnectorClear,
  onConnectorSelect,
  planEnabled,
  onTogglePlan,
}: {
  actionMenuTitle: string;
  attachmentAction?: {
    label: string;
    onSelect: () => void;
    testId?: string;
    menuItemTestId?: string;
  };
  disabled?: boolean;
  disabledReason?: string;
  inputApiRef: MutableRefObject<LexicalChatInputHandle | null>;
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string | null;
  container: HTMLElement | null;
  showPlugins: boolean;
  excludedSlashCommandNames?: readonly string[];
  /** 工程连接器选择：宿主把 `$技能名` 追加进草稿并同步工具栏选中态。 */
  onConnectorSelect?: (capability: EngineeringCapability, prompt: string) => void;
  /** 当前选中的连接器 server：行内显示勾选，再点一次同一项即取消。 */
  connectorSelectedServer?: string | null;
  onConnectorClear?: () => void;
  /** 当前草稿的计划模式开关状态；与「目标」互斥（计划模式下 /goal 会被拒绝）。 */
  planEnabled?: boolean;
  /** 「计划」行：切换草稿的计划模式。缺省时不显示该行。 */
  onTogglePlan?: () => void;
}) {
  const { intl } = useZCodeIntl();
  const platform = useOptionalPlatform();
  const diagnose = platform?.engineering?.diagnose;
  const [open, setOpen] = useState(false);
  const [quickCommands, setQuickCommands] = useState<QuickCommand[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [group, setGroup] = useState<ActionGroup | null>(null);
  const [groupQuery, setGroupQuery] = useState("");
  const [groupSelectedIndex, setGroupSelectedIndex] = useState(0);
  const [submenuBox, setSubmenuBox] = useState<ActionSubmenuBox | null>(null);
  const [connectors, setConnectors] = useState<EngineeringCapability[] | null>(null);
  const selectionStateRef = useRef<EditorState | undefined>(undefined);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const submenuInputRef = useRef<HTMLInputElement | null>(null);
  const restoreEditorFocusRef = useRef(false);
  const anchorRef = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => container?.getBoundingClientRect() ?? new DOMRect(),
      },
    }),
    [container],
  );
  const provider = useChatViewActiveTaskProvider(sessionId, workspacePath, workspaceIdentity);

  // 分组候选只在「菜单打开 + 该分组激活」时取数，未展开的分组不承担查询成本。
  const groupEnabled = open && !disabled && showPlugins;
  const groupLabels = useMemo(
    () => ({
      experts: intl.formatMessage({ id: "chat.composer.experts" }),
      skills: intl.formatMessage({ id: "chat.mention.skills.title" }),
      plugins: intl.formatMessage({ id: "chat.mention.plugins.title" }),
      connectors: intl.formatMessage({ id: "chat.composer.connectors" }),
    }),
    [intl],
  );
  const emptyTextFor = useCallback(
    (name: string) => intl.formatMessage({ id: "chat.composer.group.empty" }, { name }),
    [intl],
  );
  // 「专家」读市场专家目录（服务端下发的 ServerAgentDefinition），不是本机子智能体列表：
  // 后者永远包含内置 general-purpose / Explore，用户安装的专家在 server-agents 目录里，
  // 只有专家目录能如实反映「我装了哪些专家」。
  const expertCatalog = useInstalledExperts();
  const skillsResult = useSkillsMentionProvider(
    workspacePath,
    workspaceIdentity,
    sessionId,
    provider,
    groupQuery,
    // 打开菜单即预取：分组切换不再各发一次 RPC（草稿态那次要重扫技能目录，冷启动数秒）。
    groupEnabled,
    false,
    emptyTextFor(groupLabels.skills),
    groupLabels.skills,
  );
  const plugins = usePluginsMentionProvider(
    workspacePath,
    workspaceIdentity,
    sessionId,
    groupQuery,
    groupEnabled,
    emptyTextFor(groupLabels.plugins),
    groupLabels.plugins,
  );
  const slashCommands = useSlashCommands(workspacePath, workspaceIdentity);

  // 连接器清单只在菜单首次打开时探一次：诊断要查安装注册表，代价不低。
  useEffect(() => {
    // 连接器属于 2.1 阶段能力，1.5~2.0 不露出入口也不探测本机工程软件。
    if (
      !stageAtLeast("2.1") ||
      !open ||
      !showPlugins ||
      !onConnectorSelect ||
      !diagnose ||
      connectors !== null
    )
      return;
    let cancelled = false;
    void diagnose()
      .then((report) => {
        if (cancelled) return;
        setConnectors(
          (report.capabilities ?? []).filter((item) => item.installed && item.skillDir?.trim()),
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.warn("[chat-action-menu] 读取工程软件清单失败", error);
        setConnectors([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, showPlugins, onConnectorSelect, diagnose, connectors]);

  const groupRows = useMemo(() => {
    const rows: ActionMenuGroupRow[] = [];
    if (showPlugins) {
      for (const id of ["experts", "skills", "plugins"] as const) {
        rows.push({
          id,
          optionId: GROUP_ROWS[id].id,
          label: groupLabels[id],
          Icon: GROUP_ROWS[id].Icon,
        });
      }
    }
    if (stageAtLeast("2.1") && showPlugins && onConnectorSelect && diagnose) {
      rows.push({
        id: "connectors",
        optionId: GROUP_ROWS.connectors.id,
        label: groupLabels.connectors,
        Icon: GROUP_ROWS.connectors.Icon,
      });
    }
    return rows;
  }, [diagnose, groupLabels, onConnectorSelect, showPlugins]);

  const planLabel = intl.formatMessage({ id: "chat.composer.plan" });

  // 顶层行序固定：附件 → 目标 → 计划 → 工作流 → 四个分组。
  const rows = useMemo<ActionMenuRow[]>(() => {
    const list: ActionMenuRow[] = [];
    if (attachmentAction) list.push({ kind: "attachment" });
    if (quickCommands.includes("goal")) list.push({ kind: "command", command: "goal" });
    if (onTogglePlan) list.push({ kind: "plan" });
    if (quickCommands.includes("workflow")) list.push({ kind: "command", command: "workflow" });
    for (const groupRow of groupRows) list.push({ kind: "group", row: groupRow });
    return list;
  }, [attachmentAction, groupRows, onTogglePlan, quickCommands]);
  // 键盘导航的扁平顺序与渲染顺序同源。
  const options = rows.map(() => ({ disabled: false }));

  const activeGroupTitle = group ? groupLabels[group] : "";
  const activeGroupResult =
    group === "skills" ? skillsResult : group === "plugins" ? plugins : null;

  const connectorItems = useMemo(() => {
    if (!connectors) return [];
    const needle = groupQuery.trim().toLowerCase();
    if (!needle) return connectors;
    return connectors.filter((capability) =>
      [capability.productName, capability.bridge, capability.skillDir ?? ""].some((field) =>
        field.toLowerCase().includes(needle),
      ),
    );
  }, [connectors, groupQuery]);

  const submenuEntries: ActionSubmenuEntry[] = useMemo(() => {
    if (group === "connectors") {
      return connectorItems.map((capability) => {
        const description = [capability.bridge, capability.skillDir].filter(Boolean).join(" · ");
        return {
          id: `connector:${capability.server}`,
          label: capability.productName,
          description,
          content: (
            <span className="flex w-full min-w-0 items-center gap-2">
              <ActionSubmenuRowContent
                icon={
                  <ConnectorIcon
                    productName={capability.productName}
                    server={capability.server}
                    size={16}
                  />
                }
                label={capability.productName}
                description={description}
              />
              {capability.server === connectorSelectedServer ? (
                <CheckIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
              ) : null}
            </span>
          ),
        };
      });
    }
    if (group === "experts") {
      // 只列已安装且启用：未安装的专家点了也调不起来，列表里只会有噪音。
      const needle = groupQuery.trim().toLowerCase();
      return (expertCatalog ?? [])
        .filter((agent) => agent.installed && agent.installEnabled)
        .filter((agent) =>
          needle
            ? [agent.title, agent.name, agent.description ?? ""].some((field) =>
                field.toLowerCase().includes(needle),
              )
            : true,
        )
        .map((agent) => ({
          id: `expert:${agent.name}`,
          label: agent.title,
          description: agent.description ?? "",
          content: (
            <ActionSubmenuRowContent
              icon={
                <ExpertAvatar
                  agent={agent}
                  className="size-4 rounded-md"
                  textClassName="text-ui-xs"
                />
              }
              label={agent.title}
              description={agent.description ?? ""}
            />
          ),
        }));
    }
    return (activeGroupResult?.items ?? []).map((item) => ({
      id: item.id,
      label: item.displayLabel ?? item.label,
      description: item.disabled && item.disabledReason ? item.disabledReason : item.description,
      ...(item.disabled ? { disabled: true } : {}),
      // 插件用商店图标；技能优先借来源插件的图标，没有插件身份的用通用魔杖图标。
      content:
        item.category === "plugins" ? (
          <PluginMentionOptionContent item={item} />
        ) : (
          <ActionSubmenuRowContent
            icon={
              item.data?.pluginId || item.data?.pluginName ? (
                <PluginIcon
                  className="size-4 rounded-md"
                  fallbackIcon={<WandSparkles className="size-3.5" />}
                  iconClassName="size-3"
                  pluginId={
                    item.data?.pluginId ?? resolveOfficialPluginIdByName(item.data?.pluginName)
                  }
                />
              ) : (
                <WandSparkles className="size-3.5 shrink-0 text-foreground" />
              )
            }
            label={item.displayLabel ?? item.label}
            description={item.description}
          />
        ),
    }));
  }, [activeGroupResult, connectorItems, connectorSelectedServer, expertCatalog, group, groupQuery]);

  const closeGroup = useCallback(() => {
    setGroup(null);
    setGroupQuery("");
    setGroupSelectedIndex(0);
    contentRef.current?.focus();
  }, []);

  const openGroup = useCallback((nextGroup: ActionGroup) => {
    setGroupQuery("");
    setGroupSelectedIndex(0);
    setGroup(nextGroup);
  }, []);

  useLayoutEffect(() => {
    if (!group) {
      setSubmenuBox(null);
      return;
    }
    const rowId = GROUP_ROWS[group].id;
    const measure = () => setSubmenuBox(measureSubmenuBox(contentRef.current, rowId));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [group]);

  // 分组展开即把焦点交给搜索框：悬停打开后可以直接输入过滤，键盘也能继续在子面板里选。
  useEffect(() => {
    if (!group) return;
    submenuInputRef.current?.focus();
  }, [group]);

  const pickSubmenuEntry = (index: number) => {
    const entry = submenuEntries[index];
    if (!entry || entry.disabled || !group) return;
    if (group === "connectors") {
      const capability = connectorItems.find((item) => `connector:${item.server}` === entry.id);
      if (!capability || !onConnectorSelect) return;
      setOpen(false);
      // 再点一次已选中的连接器就是取消选择；否则选完在菜单里退不回去。
      if (capability.server === connectorSelectedServer && onConnectorClear) {
        onConnectorClear();
        return;
      }
      onConnectorSelect(capability, capability.starters?.[0] ?? capability.hint ?? "");
      return;
    }
    if (group === "experts") {
      // 专家目录的 name 才是运行时 agent 名，插入载体与市场页「召唤」同一条 markdown。
      const agent = expertCatalog?.find((item) => `expert:${item.name}` === entry.id);
      if (!agent) return;
      setOpen(false);
      restoreEditorFocusRef.current = true;
      inputApiRef.current?.insertMention(
        {
          id: `subagent:${agent.name}`,
          category: "subagents",
          label: agent.name,
          value: agent.name,
          markdown: buildSubagentMentionMarkdown(agent.name),
          ...(agent.title ? { description: agent.title } : {}),
        },
        selectionStateRef.current,
      );
      return;
    }
    const mention: MentionItem | undefined = activeGroupResult?.items.find(
      (item) => item.id === entry.id,
    );
    if (!mention) return;
    setOpen(false);
    restoreEditorFocusRef.current = true;
    inputApiRef.current?.insertMention(mention, selectionStateRef.current);
  };

  const selectOption = (index: number) => {
    if (disabled || !options[index] || options[index].disabled) return;
    const row = rows[index];
    if (!row) return;
    if (row.kind === "attachment") {
      setOpen(false);
      attachmentAction?.onSelect();
      return;
    }
    if (row.kind === "plan") {
      // 只切草稿的计划模式；开关状态由宿主写回同一份 draftConfig。
      setOpen(false);
      onTogglePlan?.();
      return;
    }
    if (row.kind === "group") {
      openGroup(row.row.id);
      return;
    }
    setOpen(false);
    restoreEditorFocusRef.current = true;
    inputApiRef.current?.insertMention(
      buildSlashApplyMentionPayload({
        id: `slash:${row.command}`,
        trigger: "/",
        value: row.command,
        label: `/${row.command}`,
        description: "",
      }),
      selectionStateRef.current,
    );
  };

  const renderMenuOption = (row: ActionMenuRow) => {
    if (row.kind === "attachment") {
      return {
        id: "attach-files",
        label: attachmentAction?.label ?? "",
        description: "",
        content: (
          <>
            <PaperclipIcon className="size-4 shrink-0" />
            <span
              className="truncate text-ui-base font-medium"
              data-testid={attachmentAction?.menuItemTestId}
            >
              {attachmentAction?.label}
            </span>
          </>
        ),
      };
    }
    if (row.kind === "plan") {
      return {
        id: "toggle-plan",
        label: planLabel,
        description: "",
        content: (
          <>
            <LightbulbIcon className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-ui-base font-medium">{planLabel}</span>
            {planEnabled ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
          </>
        ),
      };
    }
    if (row.kind === "command") {
      const { id, labelId, Icon } = QUICK_COMMANDS[row.command];
      const label = intl.formatMessage({ id: labelId });
      return {
        id,
        label,
        description: "",
        content: (
          <>
            <Icon className="size-4 shrink-0" />
            <span className="truncate text-ui-base font-medium">{label}</span>
          </>
        ),
      };
    }
    const { optionId, label, Icon } = row.row;
    return {
      id: optionId,
      label,
      description: "",
      content: (
        <>
          <Icon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-ui-base font-medium">{label}</span>
          <ChevronRightIcon className="size-3.5 shrink-0 text-foreground-subtlest" />
        </>
      ),
    };
  };

  // 命令区（附件 / 目标 / 计划 / 工作流）与能力分组之间画一条分隔线。
  const sections: MentionPanelSection[] = [
    {
      id: "commands",
      title: "",
      emptyText: "",
      options: rows.filter((row) => row.kind !== "group").map(renderMenuOption),
    },
    {
      id: "groups",
      title: "",
      emptyText: "",
      dividerBefore: true,
      options: rows.filter((row) => row.kind === "group").map(renderMenuOption),
    },
  ].filter((section) => section.options.length > 0);

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          // 打开瞬间快照，菜单打开期间候选不平移，键盘选择不会错位。
          // /goal、/workflow 都只在消息开头展开，因此只对空草稿提供；命令目录以 CLI catalog
          // 为权威（catalog 缺 workflow 说明插件被禁用），否则会把 CLI 不会展开的裸文本发给模型。
          // /goal 不再限制「仅新会话」：已有的 Session 同样支持 sendGoalCommand。
          const emptyDraft = inputApiRef.current?.getText() === "";
          const offered = (command: QuickCommand, available: boolean) =>
            emptyDraft && available && !excludedSlashCommandNames?.includes(command);
          const hasCommand = (name: QuickCommand) =>
            slashCommands.some((entry) => normalizeSlashCommandValue(entry.name) === name);
          setQuickCommands([
            ...(offered("goal", hasCommand("goal")) ? (["goal"] as const) : []),
            ...(offered("workflow", hasCommand("workflow")) ? (["workflow"] as const) : []),
          ]);
          selectionStateRef.current = inputApiRef.current?.getEditorState();
          setSelectedIndex(0);
        } else {
          setGroup(null);
          setGroupQuery("");
          setGroupSelectedIndex(0);
        }
        setOpen(nextOpen);
      }}
    >
      <ControlHintTooltip title={disabledReason ?? actionMenuTitle}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            className="gap-1 rounded-lg text-ui-base"
            onMouseDown={(event) => event.preventDefault()}
            aria-label={actionMenuTitle}
            data-testid={attachmentAction?.testId}
            disabled={disabled}
            title={disabledReason}
          >
            <PlusIcon className="size-4" />
            <span className="sr-only">{actionMenuTitle}</span>
          </Button>
        </PopoverTrigger>
      </ControlHintTooltip>
      {/* 默认按钮锚点在首次挂载时也会注册；自定义锚点必须随后注册，避免被即将卸载的旧按钮覆盖。 */}
      {container ? <PopoverAnchor virtualRef={anchorRef} /> : null}
      <PopoverContent
        ref={contentRef}
        align="start"
        side="top"
        sideOffset={0}
        // 菜单宽度按「底部三组快捷提示」放得下一行来定；比输入框窄，右侧才留得出子面板空间。
        className="w-80 max-w-[calc(100vw-1rem)] gap-0 overflow-visible border-0 bg-transparent p-0 shadow-none"
        tabIndex={-1}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          contentRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (restoreEditorFocusRef.current) {
            event.preventDefault();
            restoreEditorFocusRef.current = false;
            inputApiRef.current?.focus();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            const delta = event.key === "ArrowDown" ? 1 : -1;
            for (let step = 1; step <= options.length; step++) {
              const next = (selectedIndex + delta * step + options.length) % options.length;
              if (!options[next]?.disabled) {
                setSelectedIndex(next);
                break;
              }
            }
          } else if (event.key === "Enter" || event.key === "Tab" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            selectOption(selectedIndex);
          }
        }}
      >
        <MentionPanel
          title={actionMenuTitle}
          description=""
          listMaxHeight="min(24rem, max(8rem, calc(var(--radix-popover-content-available-height, 32rem) - 6rem)))"
          footer={
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-ui-sm text-foreground-subtle">
              {(
                [
                  ["@", "chat.composer.contextShortcut"],
                  ["/", "chat.composer.capabilityShortcut"],
                  ["$", "chat.composer.skillShortcut"],
                ] as const
              ).map(([trigger, id]) => (
                <div key={trigger} className="flex shrink-0 items-center gap-1.5">
                  <code className="flex size-5 shrink-0 items-center justify-center rounded bg-tooltip-tag font-mono text-foreground">
                    {trigger}
                  </code>
                  <span>{intl.formatMessage({ id })}</span>
                </div>
              ))}
            </div>
          }
          trigger="+"
          sections={sections}
          emptyText=""
          selectedIndex={selectedIndex}
          hasActiveQuery={false}
          onSelect={selectOption}
          onHoverOption={(optionId) => {
            if (optionId === null) return;
            const hovered = groupRows.find((row) => row.optionId === optionId);
            if (hovered) openGroup(hovered.id);
            else if (group) closeGroup();
          }}
        />
        {group && submenuBox ? (
          <ActionSubmenu
            box={submenuBox}
            emptyText={intl.formatMessage(
              { id: "chat.composer.group.empty" },
              { name: activeGroupTitle },
            )}
            entries={submenuEntries}
            inputRef={submenuInputRef}
            loading={
              group === "connectors"
                ? connectors === null
                : group === "experts"
                  ? expertCatalog === null
                  : (activeGroupResult?.loading ?? false)
            }
            loadingText={intl.formatMessage({ id: "chat.mention.category.loading" })}
            onClose={closeGroup}
            onPick={pickSubmenuEntry}
            onQueryChange={(nextQuery) => {
              setGroupQuery(nextQuery);
              setGroupSelectedIndex(0);
            }}
            onSelectedIndexChange={setGroupSelectedIndex}
            query={groupQuery}
            searchPlaceholder={intl.formatMessage(
              { id: "chat.composer.group.search" },
              { name: activeGroupTitle },
            )}
            sectionId={group}
            selectedIndex={groupSelectedIndex}
            title={activeGroupTitle}
            triggerId={`+${group}`}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
