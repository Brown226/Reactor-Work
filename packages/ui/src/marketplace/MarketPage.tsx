/* eslint-disable max-lines -- 专家·技能市场页集中维护双视图/双目录/筛选状态/动作回调与弹层接线，拆散会把同一状态的所有权散落多文件（同 SubagentsSection 先例）。 */
/**
 * 专家·技能市场页（M1，方案见 docs/未完成/未完成-专家技能市场-方案-v1.md）。
 *
 * 一个界面切换「专家 / 技能」两个视图：市场浏览（分类 chips + 搜索 + 排序 + 卡片网格
 * + 精选条）与「我的」管理（已安装清单 + 启用开关 + 卸载）。安装关系真相在服务端，
 * 动作经 P3 `IServerAgentSyncService` 与 P2 `IServerSkillSyncService`（写后 re-GET），
 * 本页不新建 store、不碰文件；未登录企业服务端时渲染登录引导而不是空列表。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { stageAtLeast } from "@zcode/shared";
import type {
  EngineeringCapability,
  EngineeringCatalogMeta,
  ServerAgentDefinition,
  ServerSkillCatalogItem,
} from "@zcode/shared";
import type { CreateTaskRequest, MarketIntent } from "@/app-shell/types.js";
import { cn } from "@/components/lib/utils.js";
import { EngineeringCapabilityCard } from "@/components/EngineeringCapabilityCard.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { buildSubagentMentionMarkdown } from "@/mentions/mentionMarkdown.js";
import type { ComposerMentionPrefill } from "@/store/zcodeSessionStoreTypes.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useReactorServer } from "@/hooks/useReactorServer.js";
import { useServerAgentSync } from "@/hooks/useServerAgentSync.js";
import { useServerSkillMarket } from "@/hooks/useServerSkillMarket.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { buildSkillUsePrefill, shouldShowSkillUseAction } from "@/marketplace/skillUsage.js";
import {
  collectEntryCategories,
  deriveCategories,
  resolveMarketplaceCategoryLabelId,
} from "@/marketplace/categories.js";
import { ConnectorDetailDialog } from "@/marketplace/ConnectorDetailDialog.js";
import { ExpertAvatar } from "@/marketplace/ExpertAvatar.js";
import { ExpertDetailDialog } from "@/marketplace/ExpertDetailDialog.js";
import { ExpertScenarioRail } from "@/marketplace/ExpertScenarioRail.js";
import { buildExpertScenarios } from "@/marketplace/expertScenarios.js";
import { MarketCardPrimaryAction, MarketCardShell } from "@/marketplace/MarketCardShell.js";
import { MarketSkeletonGrid } from "@/marketplace/MarketSkeleton.js";
import { useMarketActionState } from "@/marketplace/useMarketActionState.js";
import { buildExpertSummonPrompt, formatCompactCount } from "@/marketplace/expertSummon.js";
import { SkillDetailDialog } from "@/marketplace/SkillDetailDialog.js";
import { SkillIcon } from "@/marketplace/SkillIcon.js";
import { PluginsSection } from "@/settings/PluginsSection.js";
import { SubagentsSection } from "@/settings/SubagentsSection.js";
import { Bot, MessageCircle, MoreHorizontal, Plug, Sparkles } from "lucide-react";

export interface MarketPageProps {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  /** starters 预填新建会话（不自动发送）；宿主缺省时相关入口隐藏。 */
  onCreateTask?: (request?: CreateTaskRequest) => void;
  /** 打开插件市场主视图（技能面板内跳转用；由 Shell 提供）。 */
  onOpenPluginStore: (returnScopeKey?: string, intent?: "add-marketplace") => void;
  /** 命令面板等外部入口的视图意图；到达即切换到指定 tab/模式。 */
  marketIntent?: MarketIntent | null;
  /** 子智能体表单「管理模型」跳设置·模型分区（由 Shell 提供）。 */
  onOpenModelProviderSettings?: () => void;
  /**
   * 连接器视图的「自定义连接器」入口：跳设置·MCP 分区。
   *
   * 缺省时按钮不渲染——Web / 手机远控没有设置页，给了也是个死按钮。
   */
  onOpenMcpSettings?: () => void;
}

type MarketView = "expert" | "skill" | "connector";
type MarketMode = "market" | "mine";
type ExpertSort = "default" | "hot" | "new";
/** 技能视图的子分段：普通技能目录 vs 套件（M2/M3 #13 最小形态，不做完整 SkillHub）。 */
/** 连接器视图的加载态：三档（未接线 / 加载中 / 就绪 / 失败）在渲染时区分。 */
type ConnectorState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "ready";
      capabilities: readonly EngineeringCapability[];
      catalog?: EngineeringCatalogMeta;
    }
  | { status: "error"; message: string };

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 卡片 meta 行的日期口径：只到「月-日」，卡片不承载精确时间。 */
function formatMonthDay(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit" }).format(date);
}

function ExpertCard({
  agent,
  onOpen,
  onSummon,
  onInstall,
}: {
  agent: ServerAgentDefinition;
  onOpen: (name: string) => void;
  /** 已安装且宿主有新建会话通道时提供；卡片右上角常驻「召唤」。 */
  onSummon?: (agent: ServerAgentDefinition) => void;
  /** 未安装时的「安装」；宿主未提供时隐藏（Web 无企业服务端）。 */
  onInstall?: (name: string) => Promise<unknown>;
}) {
  const { intl, locale } = useZCodeIntl();
  const actions = useMarketActionState();
  const entry = actions.read(agent.name);
  const canSummon = Boolean(onSummon && agent.installed);
  // 未安装的专家此前整张卡没有任何动作，用户只能点进详情才知道能装。
  // 与技能卡对齐：列表层就给出「安装」这个主转化动作。
  const canInstall = Boolean(onInstall && !agent.installed);
  const description = agent.description || agent.persona?.slice(0, 120) || "";
  // meta 行只保留「能帮用户判断要不要点」的三项：归属、更新时间、使用量。
  // 已安装状态交给右上角按钮表达，不再单独占一个徽章位。
  const meta = [
    agent.official
      ? intl.formatMessage({ id: "marketplace.card.official" })
      : (agent.author ?? null),
    agent.updatedAt
      ? intl.formatMessage(
          { id: "marketplace.card.updatedAt" },
          { date: formatMonthDay(agent.updatedAt, locale) },
        )
      : null,
    agent.uses > 0
      ? intl.formatMessage(
          { id: "marketplace.card.uses" },
          { count: formatCompactCount(agent.uses, locale) },
        )
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const handleInstall = () => {
    if (!onInstall) return;
    void actions.run(agent.name, async () => {
      await onInstall(agent.name);
    });
  };

  return (
    <MarketCardShell
      testId={`expert-card-${agent.name}`}
      openLabel={agent.title}
      onOpen={() => onOpen(agent.name)}
      meta={meta}
      action={
        canSummon ? (
          <MarketCardPrimaryAction
            label={intl.formatMessage({ id: "marketplace.card.summon" })}
            onClick={() => onSummon?.(agent)}
          />
        ) : canInstall ? (
          <MarketCardPrimaryAction
            label={
              entry.phase === "pending"
                ? intl.formatMessage({ id: "marketplace.card.installing" })
                : entry.phase === "error"
                  ? intl.formatMessage({ id: "common.retry" })
                  : intl.formatMessage({ id: "marketplace.dialog.install" })
            }
            busy={entry.phase === "pending"}
            disabled={entry.phase === "pending"}
            title={entry.phase === "error" ? entry.message : undefined}
            onClick={handleInstall}
          />
        ) : undefined
      }
    >
      <div className="pointer-events-none relative z-10 flex min-w-0 items-start gap-3 pr-20">
        <ExpertAvatar agent={agent} className="size-12" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui-lg font-semibold text-foreground">{agent.title}</div>
          <p className="mt-1 line-clamp-2 text-ui-sm text-foreground-subtle">{description}</p>
        </div>
      </div>
    </MarketCardShell>
  );
}

function CardAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <span className="group/action relative inline-flex">
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
        className="flex size-8 items-center justify-center rounded-lg bg-surface text-foreground-subtle transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
      >
        {children}
      </button>
      <span className="pointer-events-none absolute -top-8 right-0 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-ui-xs font-medium text-background opacity-0 transition-opacity group-hover/action:opacity-100">
        {label}
      </span>
    </span>
  );
}

function SkillCard({
  item,
  onOpen,
  onUse,
  onInstall,
}: {
  item: ServerSkillCatalogItem;
  onOpen: (name: string) => void;
  /** 宿主提供新建会话通道时传入；安装且启用才渲染「去试试」。 */
  onUse?: (item: ServerSkillCatalogItem) => void;
  /** 未安装时的「安装」；宿主未提供时隐藏。返回 false 视为失败（hook 内部已捕获错误）。 */
  onInstall?: (name: string) => Promise<boolean>;
}) {
  const { intl, locale } = useZCodeIntl();
  const actions = useMarketActionState();
  const entry = actions.read(item.name);
  const showUse = shouldShowSkillUseAction({
    installed: item.installed,
    enabled: item.enabled,
    hasCreateTask: Boolean(onUse),
  });
  // meta 行：归属 · 版本 · 标签（最多 3 个），合并成一条 `·` 文本，不再堆 pill。
  // 打包技能（原「套件」）追加「含 N 项技能」——这是不建套件页之后唯一的套件感来源。
  // 使用量/安装量并进同一行：技能卡此前为它们单开一行，卡片高度被撑到 150px，
  // 而这一行信息密度并不比 meta 高。
  const meta = [
    item.author ?? intl.formatMessage({ id: "marketplace.card.official" }),
    item.version ? `v${item.version}` : null,
    item.packageKind === "pack" && item.subSkillCount > 0
      ? intl.formatMessage({ id: "marketplace.card.skillPackCount" }, { count: item.subSkillCount })
      : null,
    item.uses > 0
      ? intl.formatMessage(
          { id: "marketplace.card.uses" },
          { count: formatCompactCount(item.uses, locale) },
        )
      : null,
    item.hot > 0
      ? intl.formatMessage(
          { id: "marketplace.card.installs" },
          { count: formatCompactCount(item.hot, locale) },
        )
      : null,
    item.tags.length > 0 ? item.tags.slice(0, 3).join(" / ") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const handleInstall = () => {
    if (!onInstall) return;
    void actions.run(item.name, async () => {
      // 安装关系以服务端为准：hook 内部失败会返回 false 而不是抛错，这里补一层，
      // 让按钮可以显示「重试」。
      const ok = await onInstall(item.name);
      if (!ok) throw new Error(intl.formatMessage({ id: "marketplace.card.installFailed" }));
    });
  };

  return (
    <MarketCardShell
      testId={`skill-card-${item.name}`}
      openLabel={item.title}
      onOpen={() => onOpen(item.name)}
      meta={meta}
      className="gap-2.5 p-4"
      action={
        item.installed ? (
          <>
            <CardAction
              label={intl.formatMessage({ id: "marketplace.dialog.more" })}
              onClick={() => onOpen(item.name)}
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </CardAction>
            {showUse ? (
              <CardAction
                label={intl.formatMessage({ id: "marketplace.card.try" })}
                onClick={() => onUse?.(item)}
              >
                <MessageCircle className="size-4" aria-hidden="true" />
              </CardAction>
            ) : null}
          </>
        ) : onInstall ? (
          <MarketCardPrimaryAction
            label={
              entry.phase === "pending"
                ? intl.formatMessage({ id: "marketplace.card.installing" })
                : entry.phase === "error"
                  ? intl.formatMessage({ id: "common.retry" })
                  : intl.formatMessage({ id: "marketplace.dialog.install" })
            }
            busy={entry.phase === "pending"}
            disabled={entry.phase === "pending"}
            title={entry.phase === "error" ? entry.message : undefined}
            onClick={handleInstall}
          />
        ) : undefined
      }
    >
      <div className="pointer-events-none relative z-10 flex min-w-0 items-center gap-2.5 pr-20">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface text-foreground-subtle"
        >
          <SkillIcon
            icon={item.icon}
            title={item.title}
            className="size-full object-cover"
            textClassName="text-ui-base font-semibold"
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui-base font-semibold text-foreground">{item.title}</div>
          <p className="mt-0.5 line-clamp-1 text-ui-xs text-foreground-subtle">
            {item.description || ""}
          </p>
        </div>
      </div>
    </MarketCardShell>
  );
}

function LoginGate({ titleId, bodyId }: { titleId: string; bodyId: string }) {
  const { intl } = useZCodeIntl();
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-xl border border-card-border bg-card p-8 text-center">
      <h3 className="text-ui-lg font-semibold text-foreground">
        {intl.formatMessage({ id: titleId })}
      </h3>
      <p className="max-w-md text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: bodyId })}
      </p>
    </div>
  );
}

/**
 * 连接器视图：本机工程软件能力卡片墙。
 *
 * 三档状态必须区分，不能把「端口不存在」和「没有软件」混成同一个空态：
 * - 无端口（Web / 手机远控）→ 说明仅桌面端可用
 * - 有端口但还在探测 → 加载提示
 * - 就绪 → 卡片墙；空数组才是真的没检测到软件
 *
 * 搜索为空结果（「没有匹配的连接器」）与「本机未检测到工程软件」必须是两种文案：
 * 前者是过滤结果为空，后者是本机真没装，混用会让用户以为软件消失了。
 */
function ConnectorView({
  hasPort,
  state,
  query,
  onOpen,
  onRefresh,
  refreshing,
  expectServer,
  t,
}: {
  hasPort: boolean;
  state: ConnectorState;
  query: string;
  onOpen: (capability: EngineeringCapability) => void;
  onRefresh: () => void;
  refreshing: boolean;
  /** 已登录企业服务端：此时仍拿到内置清单，说明同步没成功，而不是「本地独立模式」。 */
  expectServer: boolean;
  t: (id: string, values?: Record<string, string | number>) => string;
}) {
  if (!hasPort) {
    return (
      <div className="rounded-xl border border-border bg-surface px-6 py-5">
        <p className="text-ui-sm text-foreground-subtle">{t("settings.engineering.desktopOnly")}</p>
      </div>
    );
  }
  if (state.status === "idle" || state.status === "loading") {
    return <MarketSkeletonGrid count={3} columns={3} label={t("marketplace.skeleton.loading")} />;
  }
  if (state.status === "error") {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
        {state.message}
      </div>
    );
  }
  // 目录来源行：管理台停用连接器后，界面到底读的是服务端目录还是出厂清单，
  // 此前只能靠猜。这里把来源、条数、同步时间摆出来，新增/下架是否生效一眼可见。
  const header = (
    <ConnectorCatalogHeader
      catalog={state.catalog}
      refreshing={refreshing}
      onRefresh={onRefresh}
      expectServer={expectServer}
      t={t}
    />
  );
  // 已登录却只拿到内置清单 = 服务端目录没同步成功。此时**一条都不展示**：
  // 内置清单是出厂能力，管理台可能已经整体停用，摆出来会让人以为「还能用」。
  if (state.catalog?.source === "builtin" && expectServer) {
    return (
      <div className="space-y-3">
        {header}
        <p className="py-8 text-center text-ui-base text-foreground-subtle">
          {t("marketplace.connector.catalogHidden")}
        </p>
      </div>
    );
  }
  if (state.capabilities.length === 0) {
    return (
      <div className="space-y-3">
        {header}
        <p className="py-8 text-center text-ui-base text-foreground-subtle">
          {t("marketplace.connector.empty")}
        </p>
      </div>
    );
  }
  const filtered = filterCapabilities(state.capabilities, query);
  if (filtered.length === 0) {
    return (
      <div className="space-y-3">
        {header}
        <p className="py-8 text-center text-ui-base text-foreground-subtle">
          {t("marketplace.connector.noMatch")}
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {header}
      <div
        data-testid="marketplace-connector-grid"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"
      >
        {filtered.map((capability) => (
          <EngineeringCapabilityCard
            key={capability.server}
            capability={capability}
            variant="full"
            onOpen={onOpen}
            t={t}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * 目录来源行。
 *
 * 三种状态分开说，避免「看起来一样」的三种情况被混为一谈：
 *   - server 且新鲜：服务端目录 + 同步时间；
 *   - server 但过期：目录已过期，新建连接会被守卫拦住；
 *   - builtin：从未同步成功，页面显示的是出厂清单（不是管理台下发的内容）。
 */
function ConnectorCatalogHeader({
  catalog,
  refreshing,
  onRefresh,
  expectServer,
  t,
}: {
  catalog: EngineeringCatalogMeta | undefined;
  refreshing: boolean;
  onRefresh: () => void;
  expectServer: boolean;
  t: (id: string, values?: Record<string, string | number>) => string;
}) {
  // 旧宿主不返回 catalog：不显示来源行，保持原样，避免给出错误结论。
  if (!catalog) return null;
  const time = formatCatalogTime(catalog.fetchedAt, t);
  const builtin = catalog.source === "builtin";
  // 已登录却拿到内置清单 = 同步没成功（路径 / 权限 / 接口不通），不是「本地独立模式」。
  const builtinUnexpected = builtin && expectServer;
  const label = builtin
    ? builtinUnexpected
      ? t("marketplace.connector.catalogBuiltinUnexpected")
      : t("marketplace.connector.catalogBuiltin")
    : catalog.stale
      ? t("marketplace.connector.catalogStale", { count: catalog.count, time })
      : t("marketplace.connector.catalogServer", { count: catalog.count, time });
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span
        className={cn(
          "shrink-0 rounded-full",
          builtinUnexpected
            ? "size-1.5 bg-amber-500"
            : builtin
              ? "size-1.5 bg-foreground-subtlest"
              : "size-1.5 bg-green-500",
        )}
        aria-hidden="true"
      />
      <span
        className={cn(
          "min-w-0 truncate text-ui-caption",
          builtinUnexpected
            ? "text-amber-600 dark:text-amber-400"
            : builtin || catalog.stale
              ? "text-foreground-subtle"
              : "text-foreground-subtlest",
        )}
      >
        {label}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="ml-auto h-7 shrink-0 px-2 text-ui-caption"
        disabled={refreshing}
        onClick={onRefresh}
      >
        {refreshing
          ? t("marketplace.connector.catalogRefreshing")
          : builtinUnexpected
            ? t("marketplace.connector.catalogRetry")
            : t("marketplace.connector.catalogRefresh")}
      </Button>
    </div>
  );
}

/** 同步时间的相对口径：刚同步说「刚刚」，一天内说分钟/小时，再久就给日期。 */
function formatCatalogTime(
  value: string | undefined,
  t: (id: string, values?: Record<string, string | number>) => string,
): string {
  if (!value) return "";
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes <= 0) return t("marketplace.connector.syncJustNow");
  if (minutes < 60) return t("marketplace.connector.syncMinutes", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("marketplace.connector.syncHours", { count: hours });
  return formatMonthDay(value, "zh-CN");
}

/**
 * 连接器搜索：按产品名 / 接口 / 技能包做大小写不敏感子串匹配。
 *
 * 不搜 `exePath`：安装路径是详情层信息，用它命中会让「搜 AutoCAD 却列出别的软件」
 * （同一个共享目录下的产品会互相命中）。
 */
function filterCapabilities(
  capabilities: readonly EngineeringCapability[],
  query: string,
): readonly EngineeringCapability[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return capabilities;
  return capabilities.filter((capability) =>
    [capability.productName, capability.bridge, capability.skillDir ?? ""].some((field) =>
      field.toLowerCase().includes(needle),
    ),
  );
}

export function MarketPage({
  workspacePath,
  workspaceIdentity,
  onCreateTask,
  onOpenPluginStore,
  marketIntent,
  onOpenModelProviderSettings,
  onOpenMcpSettings,
}: MarketPageProps) {
  const { intl, locale } = useZCodeIntl();
  const reactor = useReactorServer();
  const experts = useServerAgentSync();
  const skillsMarket = useServerSkillMarket();

  const [view, setView] = useState<MarketView>("expert");
  const [mode, setMode] = useState<MarketMode>("market");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<ExpertSort>("default");
  const [expertCatalog, setExpertCatalog] = useState<readonly ServerAgentDefinition[]>([]);
  const [expertOpenName, setExpertOpenName] = useState<string | null>(null);
  const [skillOpenName, setSkillOpenName] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  // 套件（M2/M3 #13）：局部 state，不新建 store；进入「套件」分段才拉取。
  // 连接器视图：工程软件能力清单。只读，数据源是桌面端 preload 的 diagnose 端口，
  // Web / 手机远控没有这个端口（platform.engineering 为 undefined）。
  const platform = usePlatform();
  const engineeringDiagnose = platform.engineering?.diagnose;
  // 目录同步兜底：诊断只读，不会自己去问服务端；进入页面和重新聚焦时先对齐一次，
  // 否则管理台停用/收回授权后，这里会一直显示上一份清单。
  const engineeringRefresh = platform.engineering?.refresh;
  const [connectorState, setConnectorState] = useState<ConnectorState>({ status: "idle" });
  // 目录手动刷新：诊断只读，页头给一个显式入口，省得用户为了「管理台刚改完」重启客户端。
  const [connectorRefreshing, setConnectorRefreshing] = useState(false);
  // 连接器详情：存 server 名而不是整条能力对象，避免诊断刷新后弹层显示陈旧数据。
  const [connectorOpenServer, setConnectorOpenServer] = useState<string | null>(null);

  const statusLoaded = reactor.status !== null;
  const loggedIn = reactor.status?.loggedIn ?? false;

  // 外部入口（命令面板「技能管理」）带入的视图意图：到达即切换到指定 tab/模式。
  useEffect(() => {
    if (!marketIntent) return;
    setView(marketIntent.view);
    setMode(marketIntent.mode);
  }, [marketIntent]);

  // 专家目录：首帧读 host 内存投影（P3 getCatalog），result 到达后跟随最新。
  // 依赖必须是稳定引用：hook 每次渲染都返回新对象，直接依赖 `experts` 会让 effect 每帧重跑；
  // 而 getCatalog 经 IPC 回包是**新数组**，setExpertCatalog 每次都是新状态 → 渲染 → effect 再来一次。
  // 修前表现为来回切 tab 时主线程被自旋占满（性能浮层显示 1 FPS）。
  const expertsAvailable = experts.available;
  const expertsGetCatalog = experts.getCatalog;
  useEffect(() => {
    if (!expertsAvailable) return;
    let active = true;
    void expertsGetCatalog()
      .then((items) => {
        if (active) setExpertCatalog(items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [expertsAvailable, expertsGetCatalog]);

  useEffect(() => {
    if (experts.result) setExpertCatalog(experts.result.catalog);
  }, [experts.result]);

  // 登录态就绪后各拉一次目录（幂等；与设置页/启动钩子互补）。
  const expertSync = experts.sync;
  const skillLoad = skillsMarket.load;
  useEffect(() => {
    if (!statusLoaded || !loggedIn) return;
    let active = true;
    void (async () => {
      try {
        const next = await expertSync();
        if (active) setExpertCatalog(next.catalog);
      } catch {
        // 失败经 experts.error 横幅展示，不打断技能侧加载。
      }
      try {
        await skillLoad();
      } finally {
        if (active) setLoadedOnce(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [expertSync, loggedIn, skillLoad, statusLoaded]);

  // 「我的·技能」改为嵌入自设置页迁入的 PluginsSection（见下方 mine 分支），本地不再自持技能开关态。

  // hook 动作具名解出（useCallback 稳定），供下方 effects / 回调依赖。
  const skillsGetDetail = skillsMarket.getDetail;

  const loadConnectorReport = useCallback(
    async (options: { refresh: boolean; silent: boolean }) => {
      if (!engineeringDiagnose) return;
      if (!options.silent) setConnectorState({ status: "loading" });
      try {
        // 先对齐再诊断：管理台刚停用的连接器不能因为本地缓存还在就继续显示。
        // 刷新失败不阻断展示——继续用上一份目录，真正的管控由连接前的新鲜度守卫兜住。
        if (options.refresh && engineeringRefresh) {
          await engineeringRefresh().catch(() => undefined);
        }
        const report = await engineeringDiagnose();
        setConnectorState({
          status: "ready",
          capabilities: report.capabilities ?? [],
          ...(report.catalog ? { catalog: report.catalog } : {}),
        });
      } catch (cause) {
        setConnectorState({ status: "error", message: toMessage(cause) });
      }
    },
    [engineeringDiagnose, engineeringRefresh],
  );

  const refreshConnectors = useCallback(() => {
    setConnectorRefreshing(true);
    void loadConnectorReport({ refresh: true, silent: true }).finally(() =>
      setConnectorRefreshing(false),
    );
  }, [loadConnectorReport]);

  // 进入「套件」分段（技能视图 + 市场模式 + 已登录）即拉一次套件摘要；幂等 GET，可重复触发。
  // 进入「连接器」视图才拉一次只读诊断；端口缺失时保持 idle，由渲染层说明「仅桌面端可用」。
  // 依赖里只放稳定引用：端口对象在宿主侧只创建一次，不会因每次渲染新建闭包而反复触发诊断。
  useEffect(() => {
    if (view !== "connector") return;
    if (!engineeringDiagnose) return;

    void loadConnectorReport({ refresh: true, silent: false });
    // 窗口重新获得焦点 = 用户很可能刚在管理台改完切回来，这时必须重新对齐；
    // silent 保证已有列表不闪回 loading 骨架。
    const onFocus = () => {
      void loadConnectorReport({ refresh: true, silent: true });
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [engineeringDiagnose, loadConnectorReport, view]);

  const runExpertAction = useCallback(
    async (operation: () => Promise<{ catalog: readonly ServerAgentDefinition[] }>) => {
      setActionError(null);
      try {
        const next = await operation();
        setExpertCatalog(next.catalog);
      } catch (cause) {
        setActionError(toMessage(cause));
      }
    },
    [],
  );

  const expertSelected =
    (expertOpenName ? expertCatalog.find((agent) => agent.name === expertOpenName) : null) ?? null;
  const skillSelected =
    (skillOpenName ? skillsMarket.catalog.find((item) => item.name === skillOpenName) : null) ??
    null;
  // 连接器详情从最新诊断结果里按 server 名解析：诊断刷新后弹层跟着更新，不留陈旧快照。
  const connectorSelected =
    (connectorOpenServer && connectorState.status === "ready"
      ? connectorState.capabilities.find((item) => item.server === connectorOpenServer)
      : null) ?? null;

  const handleExpertStarter = useCallback(
    (agent: ServerAgentDefinition, prompt: string) => {
      if (!onCreateTask) return;
      const mention: ComposerMentionPrefill = {
        id: `subagent:${agent.name}`,
        category: "subagents",
        label: agent.name,
        value: agent.name,
        markdown: buildSubagentMentionMarkdown(agent.name),
        ...(agent.title ? { description: agent.title } : {}),
      };
      onCreateTask({
        initialPrompt: `${mention.markdown} ${prompt.trim()}`.trim(),
        initialPromptMention: mention,
      });
    },
    [onCreateTask],
  );

  const handleExpertSummon = useCallback(
    (agent: ServerAgentDefinition) => {
      handleExpertStarter(agent, buildExpertSummonPrompt(agent, intl, locale));
    },
    [handleExpertStarter, intl, locale],
  );

  const handleSkillStarter = useCallback(
    (item: ServerSkillCatalogItem) => {
      if (!onCreateTask) return;
      // 技能无 starters 字段（服务端 catalog 暂无，§7-U7），故只预填 `$技能名` mention、
      // 不替用户编任务描述；发送通道与专家召唤同源，只写草稿不自动发送。
      const mention = buildSkillUsePrefill(item.name, item.title);
      onCreateTask({
        initialPrompt: mention.markdown,
        initialPromptMention: mention,
      });
    },
    [onCreateTask],
  );

  /**
   * 连接器「在对话里使用」：预填 `$工程技能名` mention + 该软件的示例用法。
   *
   * 与技能使用同源（只写草稿、绝不自动发送）。技能名来自 `skillDir`
   * （如 `Tekla-Link`），它是随包内置技能的目录名，与 `$` 面板里的名字一致。
   */
  const handleConnectorUse = useCallback(
    (capability: EngineeringCapability, prompt: string) => {
      if (!onCreateTask || !capability.skillDir) return;
      const mention = buildSkillUsePrefill(capability.skillDir, capability.productName);
      const trimmed = prompt.trim();
      onCreateTask({
        initialPrompt: trimmed ? `${mention.markdown} ${trimmed}` : mention.markdown,
        initialPromptMention: mention,
      });
    },
    [onCreateTask],
  );

  // 分类 chips 由服务端数据派生：词表不再写死，服务端新增/改名/下架后下一次目录同步即生效
  // （顺序按该分类下的条目数，多的在前）。
  // 同时收 `category` 与 `tags`：服务端的「分类」在实际部署里主要靠标签承载——
  // 管理台的策展分类 `curation.category` / `preset.category` 常常是空的，只取它会让
  // 筛选栏只剩「全部」。
  const expertCategories = useMemo(
    () =>
      deriveCategories(
        expertCatalog.map((agent) => collectEntryCategories(agent.category, agent.tags)),
        locale,
      ),
    [expertCatalog, locale],
  );

  const skillCategories = useMemo(
    () =>
      deriveCategories(
        skillsMarket.catalog.map((item) => collectEntryCategories(item.category, item.tags)),
        locale,
      ),
    [locale, skillsMarket.catalog],
  );

  // 已知码翻成文案，未知码原样显示（词表在服务端，客户端不维护分类值）。
  const categoryLabel = useCallback(
    (code: string): string => {
      const labelId = resolveMarketplaceCategoryLabelId(code);
      return labelId ? intl.formatMessage({ id: labelId }) : code;
    },
    [intl],
  );

  // 分类命中该条目的分类集合（category + 标签）；与 deriveCategories 同一合并口径。
  const matchesCategory = useCallback(
    (value: string | null, tags: readonly string[]) => {
      if (category === "all") return true;
      const target = category.toLowerCase();
      return collectEntryCategories(value, tags).some((entry) => entry.toLowerCase() === target);
    },
    [category],
  );

  // 场景栏与 chips 同源（分类 = 场景），顺序沿用「条目多的在前」。
  // 只在未搜索、未选分类时出现：过滤态下的场景栏会和结果集不一致。
  const expertScenarios = useMemo(
    () =>
      buildExpertScenarios({
        agents: expertCatalog,
        categories: expertCategories,
        labelOf: categoryLabel,
      }),
    [categoryLabel, expertCatalog, expertCategories],
  );

  /** 场景内点击专家：能直接开工的就召唤，否则退回详情（与卡片行为的差别只在「少一步」）。 */
  const handleScenarioPick = useCallback(
    (agent: ServerAgentDefinition) => {
      if (agent.installed && onCreateTask) {
        handleExpertSummon(agent);
        return;
      }
      setExpertOpenName(agent.name);
    },
    [handleExpertSummon, onCreateTask],
  );

  const expertItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = expertCatalog.filter((agent) => {
      if (!matchesCategory(agent.category, agent.tags)) {
        return false;
      }
      if (!normalizedQuery) return true;
      return [
        agent.name,
        agent.title,
        agent.description ?? "",
        agent.tags.join(" "),
        agent.author ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
    });
    if (sort === "hot") return [...filtered].sort((left, right) => right.hot - left.hot);
    if (sort === "new")
      return [...filtered].sort((left, right) =>
        (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""),
      );
    return filtered;
  }, [expertCatalog, matchesCategory, query, sort]);

  const skillItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = skillsMarket.catalog.filter((item) => {
      if (!matchesCategory(item.category, item.tags)) {
        return false;
      }
      if (!normalizedQuery) return true;
      return [
        item.name,
        item.title,
        item.description ?? "",
        item.category ?? "",
        item.tags.join(" "),
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
    });
    // 之前技能侧完全没应用排序：切「最热 / 最新」只有专家列表会变。
    if (sort === "hot") return [...filtered].sort((left, right) => right.hot - left.hot);
    if (sort === "new")
      return [...filtered].sort((left, right) =>
        (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""),
      );
    return filtered;
  }, [matchesCategory, query, skillsMarket.catalog, sort]);

  const expertInstalledCount = expertCatalog.filter((agent) => agent.installed).length;
  const skillInstalledCount = skillsMarket.catalog.filter((item) => item.installed).length;
  const categories = view === "expert" ? expertCategories : skillCategories;

  // 切换「专家 / 技能」时两套分类不同，选中项不属于当前词表就回到全部。
  useEffect(() => {
    if (!categories.includes(category)) setCategory("all");
  }, [categories, category]);

  const noticeId = (() => {
    const expertResult = experts.result;
    const flag =
      skillsMarket.notice ??
      (expertResult
        ? expertResult.skippedNotLoggedIn
          ? "notLoggedIn"
          : expertResult.authExpired
            ? "authExpired"
            : expertResult.offline
              ? "offline"
              : null
        : null);
    if (flag === "offline") return "settings.subagents.serverSync.offline";
    if (flag === "authExpired") return "settings.subagents.serverSync.authExpired";
    if (flag === "notLoggedIn") return "settings.subagents.serverSync.notLoggedIn";
    return null;
  })();
  const bannerError = actionError ?? experts.error ?? skillsMarket.error;

  if (statusLoaded && !loggedIn) {
    return (
      <div data-testid="marketplace-root">
        <LoginGate titleId="marketplace.login.title" bodyId="marketplace.login.body" />
      </div>
    );
  }
  if (!experts.available && !skillsMarket.available) {
    return (
      <div data-testid="marketplace-root">
        <LoginGate titleId="marketplace.login.title" bodyId="marketplace.unavailable" />
      </div>
    );
  }

  const sortItems: Array<{ key: ExpertSort; label: string }> = [
    { key: "default", label: intl.formatMessage({ id: "marketplace.sort.default" }) },
    { key: "hot", label: intl.formatMessage({ id: "marketplace.sort.hot" }) },
    { key: "new", label: intl.formatMessage({ id: "marketplace.sort.new" }) },
  ];
  const mineLabel =
    mode === "mine"
      ? intl.formatMessage({ id: "marketplace.mine.back" })
      : view === "expert"
        ? `${intl.formatMessage({ id: "marketplace.mine.experts" })} ${expertInstalledCount}`
        : `${intl.formatMessage({ id: "marketplace.mine.skills" })} ${skillInstalledCount}`;

  return (
    <div data-testid="marketplace-root" className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-8 items-center gap-1 rounded-lg bg-surface p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={view === "expert"}
            data-testid="marketplace-tab-expert"
            onClick={() => {
              setView("expert");
              setCategory("all");
            }}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-md px-3 text-ui-base font-medium transition-colors",
              view === "expert"
                ? "bg-card text-foreground ring-1 ring-border"
                : "text-foreground-subtle hover:text-foreground",
            )}
          >
            <Bot className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "marketplace.tab.expert" })}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "skill"}
            data-testid="marketplace-tab-skill"
            onClick={() => {
              setView("skill");
              setCategory("all");
            }}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-md px-3 text-ui-base font-medium transition-colors",
              view === "skill"
                ? "bg-card text-foreground ring-1 ring-border"
                : "text-foreground-subtle hover:text-foreground",
            )}
          >
            <Sparkles className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "marketplace.tab.skill" })}
          </button>
          {stageAtLeast("2.1") ? (
            <button
              type="button"
              role="tab"
              aria-selected={view === "connector"}
              data-testid="marketplace-tab-connector"
              onClick={() => {
                setView("connector");
                setCategory("all");
              }}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-3 text-ui-base font-medium transition-colors",
                view === "connector"
                  ? "bg-card text-foreground ring-1 ring-border"
                  : "text-foreground-subtle hover:text-foreground",
              )}
            >
              <Plug className="size-4" aria-hidden="true" />
              {intl.formatMessage({ id: "marketplace.tab.connector" })}
            </button>
          ) : null}
        </div>

        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          {view === "expert" && mode === "market" ? (
            <div className="hidden items-center gap-1 sm:flex" role="group">
              {sortItems.map((item) => (
                <Button
                  key={item.key}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={sort === item.key}
                  className={cn("h-7 px-2", sort === item.key && "bg-selected")}
                  onClick={() => setSort(item.key)}
                >
                  {item.label}
                </Button>
              ))}
            </div>
          ) : null}
          {/* 连接器没有「我的」概念，但有搜索（按产品名/接口/技能包过滤）。 */}
          {view === "connector" ? (
            <>
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={intl.formatMessage({ id: "marketplace.connector.searchPlaceholder" })}
                aria-label={intl.formatMessage({ id: "marketplace.connector.searchPlaceholder" })}
                className="h-8 w-full sm:w-56"
              />
              {/* 自定义连接器 = 设置·MCP 分区；宿主没有设置页时整块隐藏。 */}
              {onOpenMcpSettings ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="marketplace-connector-custom"
                  onClick={onOpenMcpSettings}
                >
                  <Plug className="size-4" aria-hidden="true" />
                  {intl.formatMessage({ id: "marketplace.connector.custom" })}
                </Button>
              ) : null}
            </>
          ) : null}
          {view === "connector" ? null : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="marketplace-mine-toggle"
                onClick={() => setMode((current) => (current === "market" ? "mine" : "market"))}
              >
                {mineLabel}
              </Button>
              {/* 迁入的技能/子智能体面板各自带搜索框；「我的」下隐藏市场搜索，避免双输入框。 */}
              {mode === "mine" ? null : (
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={intl.formatMessage({ id: "marketplace.search.placeholder" })}
                  aria-label={intl.formatMessage({ id: "marketplace.search.placeholder" })}
                  className="h-8 w-full sm:w-56"
                />
              )}
            </>
          )}
        </div>
      </div>

      {noticeId ? (
        <div className="rounded-lg border border-border bg-surface px-3 py-2 text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: noticeId })}
        </div>
      ) : null}
      {bannerError ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          {bannerError}
        </div>
      ) : null}

      {view === "connector" ? (
        <ConnectorView
          hasPort={Boolean(engineeringDiagnose)}
          state={connectorState}
          query={query}
          onOpen={(capability) => setConnectorOpenServer(capability.server)}
          onRefresh={refreshConnectors}
          refreshing={connectorRefreshing}
          expectServer={loggedIn}
          t={(id, values) => intl.formatMessage({ id }, values as never)}
        />
      ) : mode === "market" ? (
        <>
          <div className="flex min-w-0 gap-1.5 overflow-x-auto pb-1 [scrollbar-gutter:stable]">
            {categories.map((code) => (
              <button
                key={code}
                type="button"
                aria-pressed={category === code}
                onClick={() => setCategory(code)}
                className={cn(
                  "h-7 shrink-0 rounded-lg px-3 text-ui-sm transition-colors",
                  category === code
                    ? "bg-selected font-medium text-foreground"
                    : "text-foreground-subtle hover:bg-surface-hover hover:text-foreground",
                )}
              >
                {categoryLabel(code)}
              </button>
            ))}
          </div>

          {view === "expert" && !query.trim() && category === "all" ? (
            <ExpertScenarioRail scenarios={expertScenarios} onPick={handleScenarioPick} />
          ) : null}

          {view === "skill" &&
          skillsMarket.featured.length > 0 &&
          !query.trim() &&
          category === "all" ? (
            <section className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-ui-base font-medium text-foreground">
                <Sparkles className="size-4 text-foreground-subtle" aria-hidden="true" />
                {intl.formatMessage({ id: "marketplace.featured" })}
              </h4>
              <div className="flex min-w-0 gap-2 overflow-x-auto pb-1">
                {skillsMarket.featured.map((item) => (
                  <button
                    key={`featured-${item.id}`}
                    type="button"
                    onClick={() => setSkillOpenName(item.name)}
                    className="flex w-40 shrink-0 flex-col gap-1 rounded-xl border border-card-border bg-card p-3 text-left transition-colors hover:border-border-hover hover:bg-card-selected focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="size-6 shrink-0 overflow-hidden rounded-md"
                      >
                        <SkillIcon
                          icon={item.icon}
                          title={item.title}
                          className="size-full object-cover"
                          textClassName="text-ui-sm"
                        />
                      </span>
                      <span className="truncate text-ui-sm font-medium text-foreground">
                        {item.title}
                      </span>
                    </span>
                    <span className="line-clamp-2 text-ui-xs text-foreground-subtle">
                      {item.description || ""}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {statusLoaded && loggedIn && !loadedOnce ? (
            <MarketSkeletonGrid
              count={view === "expert" ? 8 : 6}
              columns={view === "expert" ? 4 : 3}
              label={intl.formatMessage({ id: "marketplace.skeleton.loading" })}
            />
          ) : (view === "expert" ? expertItems : skillItems).length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-card-border bg-card px-6 py-10 text-center">
              <p className="text-ui-base font-medium text-foreground">
                {intl.formatMessage({
                  id:
                    query.trim() || category !== "all"
                      ? "marketplace.empty"
                      : view === "expert"
                        ? "marketplace.empty.expert"
                        : "marketplace.empty.skill",
                })}
              </p>
              {query.trim() || category !== "all" ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setQuery("");
                    setCategory("all");
                  }}
                >
                  {intl.formatMessage({ id: "marketplace.empty.clearFilters" })}
                </Button>
              ) : view === "expert" ? (
                <Button variant="outline" size="sm" onClick={() => setView("skill")}>
                  {intl.formatMessage({ id: "marketplace.empty.expertAction" })}
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => onOpenPluginStore()}>
                  {intl.formatMessage({ id: "marketplace.empty.skillAction" })}
                </Button>
              )}
            </div>
          ) : (
            <div
              // 专家与技能都是 3 列：专家卡此前 4 列，标题/描述挤到两行断字，
              // 右上角也放不下「召唤 / 安装」；技能卡内容更少，3 列已足够疏朗。
              className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
            >
              {view === "expert"
                ? expertItems.map((agent) => (
                    <ExpertCard
                      key={agent.id}
                      agent={agent}
                      onOpen={(name) => setExpertOpenName(name)}
                      onSummon={agent.installed && onCreateTask ? handleExpertSummon : undefined}
                      onInstall={
                        experts.available && !agent.installed
                          ? (name) => experts.install(name)
                          : undefined
                      }
                    />
                  ))
                : skillItems.map((item) => (
                    <SkillCard
                      key={item.id}
                      item={item}
                      onOpen={(name) => setSkillOpenName(name)}
                      onUse={onCreateTask ? handleSkillStarter : undefined}
                      onInstall={(name) => skillsMarket.install(name)}
                    />
                  ))}
            </div>
          )}
        </>
      ) : view === "skill" ? (
        <div data-testid="marketplace-manage-skills" className="min-w-0">
          {/* 技能管理面板整体自设置页迁入（方案 §5.1 追加决策）：自带范围切换、搜索与详情弹窗。 */}
          <PluginsSection
            mode="skill"
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            onCreateTask={onCreateTask}
            onOpenPluginStore={onOpenPluginStore}
          />
        </div>
      ) : (
        <div data-testid="marketplace-manage-subagents" className="min-w-0">
          {/* 子智能体管理面板整体自设置页迁入（方案 §5.1 追加决策）：自带范围切换、搜索、新建与企业专家目录。 */}
          <SubagentsSection onManageModels={onOpenModelProviderSettings} />
        </div>
      )}

      <ExpertDetailDialog
        agent={expertSelected}
        busy={experts.busy}
        onClose={() => setExpertOpenName(null)}
        onInstall={(name) => void runExpertAction(() => experts.install(name))}
        onUninstall={(name) => void runExpertAction(() => experts.uninstall(name))}
        onToggleEnabled={(name, enabled) =>
          void runExpertAction(() => experts.setInstallEnabled(name, enabled))
        }
        onStarter={
          expertSelected?.installed && onCreateTask
            ? (prompt) => handleExpertStarter(expertSelected, prompt)
            : undefined
        }
        onSummon={
          expertSelected?.installed && onCreateTask
            ? (prompt) => handleExpertStarter(expertSelected, prompt)
            : undefined
        }
        // 服务端模型目录未加载时不判定（null），避免误报「模型不可用」。
        availableModels={reactor.status?.models ?? null}
      />
      <SkillDetailDialog
        item={skillSelected}
        busy={skillsMarket.busy}
        onClose={() => setSkillOpenName(null)}
        onInstall={(name) => void skillsMarket.install(name)}
        onUninstall={(name) => void skillsMarket.uninstall(name)}
        onFavorite={(name, favorited) => void skillsMarket.setFavorite(name, favorited)}
        // 使用入口（与卡片同源）：安装后才给；宿主无新建会话通道时整块隐藏。
        onUse={
          skillSelected?.installed && onCreateTask ? (item) => handleSkillStarter(item) : undefined
        }
        // 详情通道（M2 #2）：宿主不支持时整块隐藏详情区，而不是展示必然失败的加载态。
        detailLoader={skillsMarket.available ? skillsGetDetail : undefined}
      />
      <ConnectorDetailDialog
        capability={connectorSelected}
        onClose={() => setConnectorOpenServer(null)}
        // 传了通道不代表按钮一定出现：弹层自己再判「已安装 + 有技能包」。
        onUse={onCreateTask ? handleConnectorUse : undefined}
      />
    </div>
  );
}
