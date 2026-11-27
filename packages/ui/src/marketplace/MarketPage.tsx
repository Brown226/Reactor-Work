/* eslint-disable max-lines -- 专家·技能市场页集中维护双视图/双目录/筛选状态/动作回调与弹层接线，拆散会把同一状态的所有权散落多文件（同 SubagentsSection 先例）。 */
/**
 * 专家·技能市场页（M1，方案见 docs/未完成-专家技能市场-方案-v1.md）。
 *
 * 一个界面切换「专家 / 技能」两个视图：市场浏览（分类 chips + 搜索 + 排序 + 卡片网格
 * + 精选条）与「我的」管理（已安装清单 + 启用开关 + 卸载）。安装关系真相在服务端，
 * 动作经 P3 `IServerAgentSyncService` 与 P2 `IServerSkillSyncService`（写后 re-GET），
 * 本页不新建 store、不碰文件；未登录企业服务端时渲染登录引导而不是空列表。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  EngineeringCapability,
  ServerAgentDefinition,
  ServerSkillBundleSummary,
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
import { ConnectorDetailDialog } from "@/marketplace/ConnectorDetailDialog.js";
import { ExpertDetailDialog } from "@/marketplace/ExpertDetailDialog.js";
import { SkillBundleDialog } from "@/marketplace/SkillBundleDialog.js";
import { SkillDetailDialog } from "@/marketplace/SkillDetailDialog.js";
import { PluginsSection } from "@/settings/PluginsSection.js";
import { SubagentsSection } from "@/settings/SubagentsSection.js";
import { Bot, PackageOpen, Plug, Sparkles } from "lucide-react";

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
type SkillSegment = "skills" | "bundles";
/** 连接器视图的加载态：三档（未接线 / 加载中 / 就绪 / 失败）在渲染时区分。 */
type ConnectorState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; capabilities: readonly EngineeringCapability[] }
  | { status: "error"; message: string };

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ExpertCard({
  agent,
  onOpen,
}: {
  agent: ServerAgentDefinition;
  onOpen: (name: string) => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <button
      type="button"
      data-testid={`expert-card-${agent.name}`}
      onClick={() => onOpen(agent.name)}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-card-border bg-card p-3.5 text-left transition-colors hover:border-border-hover hover:bg-card-selected focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background text-ui-base text-foreground-subtle ring-1 ring-border"
        >
          {agent.emoji || agent.title.slice(0, 1)}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-ui-base font-semibold text-foreground">
            {agent.title}
          </span>
          {agent.author ? (
            <span className="block truncate text-ui-sm text-foreground-subtlest">
              {agent.author}
            </span>
          ) : null}
        </span>
        {agent.installed ? (
          <span className="ml-auto inline-flex min-w-0 shrink-0 items-center rounded-md bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle ring-1 ring-border">
            {intl.formatMessage({ id: "marketplace.card.installed" })}
          </span>
        ) : null}
      </div>
      <p className="line-clamp-2 text-ui-sm text-foreground-subtle">
        {agent.description || agent.persona?.slice(0, 120) || ""}
      </p>
      {agent.tags.length > 0 ? (
        <div className="flex min-w-0 flex-wrap gap-1">
          {agent.tags.slice(0, 3).map((tag) => (
            <span
              key={tag}
              className="inline-flex min-h-5 items-center rounded-md bg-surface px-1.5 text-ui-xs text-foreground-subtle ring-1 ring-border"
            >
              {tag}
            </span>
          ))}
        </div>
      ) : null}
    </button>
  );
}

function SkillCard({
  item,
  onOpen,
  onUse,
}: {
  item: ServerSkillCatalogItem;
  onOpen: (name: string) => void;
  /** 宿主提供新建会话通道时传入；安装且启用才渲染「使用」。 */
  onUse?: (item: ServerSkillCatalogItem) => void;
}) {
  const { intl } = useZCodeIntl();
  // 外壳不能是 <button>：内嵌「使用」按钮在 HTML 非法。主体点击区独立成 button，
  // 焦点/hover 样式随它走，卡片外壳只承担视觉（DESIGN.md 卡片外壳约定不变）。
  const showUse = shouldShowSkillUseAction({
    installed: item.installed,
    enabled: item.enabled,
    hasCreateTask: Boolean(onUse),
  });
  return (
    <div
      data-testid={`skill-card-${item.name}`}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-card-border bg-card p-3.5 transition-colors hover:border-border-hover hover:bg-card-selected"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={() => onOpen(item.name)}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
        >
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background text-ui-base text-foreground-subtle ring-1 ring-border"
          >
            {item.icon || item.title.slice(0, 1)}
          </span>
          <span className="min-w-0 truncate text-ui-base font-semibold text-foreground">
            {item.title}
          </span>
        </button>
        <span className="flex shrink-0 items-center gap-1.5">
          {showUse ? (
            <Button type="button" size="sm" onClick={() => onUse?.(item)}>
              {intl.formatMessage({ id: "marketplace.card.use" })}
            </Button>
          ) : null}
          {item.installed ? (
            <span className="inline-flex min-h-5 items-center rounded-md bg-surface px-1.5 text-ui-xs text-foreground-subtle ring-1 ring-border">
              {intl.formatMessage({ id: "marketplace.card.installed" })}
            </span>
          ) : null}
        </span>
      </div>
      <button
        type="button"
        onClick={() => onOpen(item.name)}
        className="rounded-lg text-left focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
      >
        <span className="line-clamp-2 block text-ui-sm text-foreground-subtle">
          {item.description || ""}
        </span>
      </button>
    </div>
  );
}

function BundleCard({
  bundle,
  onOpen,
}: {
  bundle: ServerSkillBundleSummary;
  onOpen: (id: number) => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <button
      type="button"
      data-testid={`bundle-card-${bundle.id}`}
      onClick={() => onOpen(bundle.id)}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-card-border bg-card p-3.5 text-left transition-colors hover:border-border-hover hover:bg-card-selected focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background text-ui-base text-foreground-subtle ring-1 ring-border"
        >
          {bundle.icon || <PackageOpen className="size-4" aria-hidden="true" />}
        </span>
        <span className="min-w-0 truncate text-ui-base font-semibold text-foreground">
          {bundle.title}
        </span>
        {bundle.allInstalled ? (
          <span className="ml-auto inline-flex min-w-0 shrink-0 items-center rounded-md bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle ring-1 ring-border">
            {intl.formatMessage({ id: "marketplace.card.installed" })}
          </span>
        ) : null}
      </div>
      <p className="line-clamp-2 text-ui-sm text-foreground-subtle">{bundle.description || ""}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="inline-flex min-h-5 items-center rounded-md bg-surface px-1.5 text-ui-xs text-foreground-subtle ring-1 ring-border">
          {intl.formatMessage(
            { id: "marketplace.bundle.memberCount" },
            { count: bundle.memberCount },
          )}
        </span>
        {!bundle.allInstalled && bundle.installedCount > 0 ? (
          <span className="inline-flex min-h-5 items-center rounded-md bg-surface px-1.5 text-ui-xs text-foreground-subtle ring-1 ring-border">
            {intl.formatMessage(
              { id: "marketplace.bundle.installedProgress" },
              { installed: bundle.installedCount, total: bundle.memberCount },
            )}
          </span>
        ) : null}
      </div>
    </button>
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
  t,
}: {
  hasPort: boolean;
  state: ConnectorState;
  query: string;
  onOpen: (capability: EngineeringCapability) => void;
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
    return (
      <p className="py-8 text-center text-ui-base text-foreground-subtle">
        {t("common.loading")}
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
        {state.message}
      </div>
    );
  }
  if (state.capabilities.length === 0) {
    return (
      <p className="py-8 text-center text-ui-base text-foreground-subtle">
        {t("marketplace.connector.empty")}
      </p>
    );
  }
  const filtered = filterCapabilities(state.capabilities, query);
  if (filtered.length === 0) {
    return (
      <p className="py-8 text-center text-ui-base text-foreground-subtle">
        {t("marketplace.connector.noMatch")}
      </p>
    );
  }
  return (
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
  );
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
  const { intl } = useZCodeIntl();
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
  const [skillSegment, setSkillSegment] = useState<SkillSegment>("skills");
  const [bundles, setBundles] = useState<readonly ServerSkillBundleSummary[]>([]);
  const [bundlesLoading, setBundlesLoading] = useState(false);
  const [bundlesError, setBundlesError] = useState<string | null>(null);
  const [bundleOpenId, setBundleOpenId] = useState<number | null>(null);
  // 连接器视图：工程软件能力清单。只读，数据源是桌面端 preload 的 diagnose 端口，
  // Web / 手机远控没有这个端口（platform.engineering 为 undefined）。
  const platform = usePlatform();
  const engineeringDiagnose = platform.engineering?.diagnose;
  const [connectorState, setConnectorState] = useState<ConnectorState>({ status: "idle" });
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
  useEffect(() => {
    if (!experts.available) return;
    let active = true;
    void experts
      .getCatalog()
      .then((items) => {
        if (active) setExpertCatalog(items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [experts]);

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
  const skillsListBundles = skillsMarket.listBundles;
  const skillsGetBundleDetail = skillsMarket.getBundleDetail;
  const skillsInstallBundle = skillsMarket.installBundle;

  // 进入「套件」分段（技能视图 + 市场模式 + 已登录）即拉一次套件摘要；幂等 GET，可重复触发。
  useEffect(() => {
    if (view !== "skill" || mode !== "market" || skillSegment !== "bundles") return;
    if (!statusLoaded || !loggedIn) return;
    let active = true;
    setBundlesLoading(true);
    setBundlesError(null);
    void skillsListBundles()
      .then((items) => {
        if (active) setBundles(items);
      })
      .catch((cause) => {
        if (active) setBundlesError(toMessage(cause));
      })
      .finally(() => {
        if (active) setBundlesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loggedIn, mode, skillSegment, skillsListBundles, statusLoaded, view]);

  // 进入「连接器」视图才拉一次只读诊断；端口缺失时保持 idle，由渲染层说明「仅桌面端可用」。
  // 依赖里只放 diagnose 引用与视图：端口对象在宿主侧只创建一次，引用稳定，
  // 不会因为每次渲染新建闭包而反复触发诊断。
  useEffect(() => {
    if (view !== "connector") return;
    if (!engineeringDiagnose) return;
    let active = true;
    setConnectorState({ status: "loading" });
    void engineeringDiagnose()
      .then((report) => {
        if (active) setConnectorState({ status: "ready", capabilities: report.capabilities ?? [] });
      })
      .catch((cause) => {
        if (active) setConnectorState({ status: "error", message: toMessage(cause) });
      });
    return () => {
      active = false;
    };
  }, [engineeringDiagnose, view]);

  const bundleItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return bundles;
    return bundles.filter((bundle) =>
      [bundle.name, bundle.title, bundle.description ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery),
    );
  }, [bundles, query]);

  const handleBundleInstall = useCallback(
    async (id: number) => {
      // 服务端整套安装（service 内已完成落盘 reconcile）+ 目录投影刷新（hook 内）。
      await skillsInstallBundle(id);
      // 安装改变 installedCount：尽力重拉套件列表；失败可忽略（弹层自己会重拉详情刷新 n/m）。
      try {
        setBundles(await skillsListBundles());
      } catch {
        // 列表刷新失败不回滚安装结果，下次进入分段会重拉。
      }
    },
    [skillsInstallBundle, skillsListBundles],
  );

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

  const expertCategories = useMemo(() => {
    const categories = [
      ...new Set(
        expertCatalog
          .map((agent) => agent.category)
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    if (categories.length > 0) return ["all", ...categories];
    return ["all", ...new Set(expertCatalog.flatMap((agent) => agent.tags))];
  }, [expertCatalog]);

  const skillCategories = useMemo(
    () => [
      "all",
      ...new Set(
        skillsMarket.catalog
          .map((item) => item.category)
          .filter((value): value is string => Boolean(value)),
      ),
    ],
    [skillsMarket.catalog],
  );

  const categoryLabel = useCallback(
    (code: string): string => {
      switch (code) {
        case "all":
          return intl.formatMessage({ id: "marketplace.category.all" });
        case "office":
          return intl.formatMessage({ id: "marketplace.category.office" });
        case "dev":
          return intl.formatMessage({ id: "marketplace.category.dev" });
        case "data":
          return intl.formatMessage({ id: "marketplace.category.data" });
        case "content":
          return intl.formatMessage({ id: "marketplace.category.content" });
        case "other":
          return intl.formatMessage({ id: "marketplace.category.other" });
        default:
          return code;
      }
    },
    [intl],
  );

  const expertItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = expertCatalog.filter((agent) => {
      if (category !== "all" && agent.category !== category && !agent.tags.includes(category)) {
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
  }, [category, expertCatalog, query, sort]);

  const skillItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return skillsMarket.catalog.filter((item) => {
      if (category !== "all" && item.category !== category && !item.tags.includes(category)) {
        return false;
      }
      if (!normalizedQuery) return true;
      return [item.name, item.title, item.description ?? "", item.tags.join(" ")]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [category, query, skillsMarket.catalog]);

  const expertInstalledCount = expertCatalog.filter((agent) => agent.installed).length;
  const skillInstalledCount = skillsMarket.catalog.filter((item) => item.installed).length;
  const categories = view === "expert" ? expertCategories : skillCategories;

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
        </div>

        {/* 技能视图子分段：技能目录 / 套件（M2/M3 #13 最小形态，与主 tab 同视觉语言）。 */}
        {view === "skill" && mode === "market" ? (
          <div className="flex h-8 items-center gap-1 rounded-lg bg-surface p-1" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={skillSegment === "skills"}
              data-testid="marketplace-segment-skills"
              onClick={() => setSkillSegment("skills")}
              className={cn(
                "flex h-7 items-center rounded-md px-3 text-ui-base font-medium transition-colors",
                skillSegment === "skills"
                  ? "bg-card text-foreground ring-1 ring-border"
                  : "text-foreground-subtle hover:text-foreground",
              )}
            >
              {intl.formatMessage({ id: "marketplace.segment.skills" })}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={skillSegment === "bundles"}
              data-testid="marketplace-segment-bundles"
              onClick={() => setSkillSegment("bundles")}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-3 text-ui-base font-medium transition-colors",
                skillSegment === "bundles"
                  ? "bg-card text-foreground ring-1 ring-border"
                  : "text-foreground-subtle hover:text-foreground",
              )}
            >
              <PackageOpen className="size-4" aria-hidden="true" />
              {intl.formatMessage({ id: "marketplace.segment.bundles" })}
            </button>
          </div>
        ) : null}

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

          {view === "skill" &&
          skillSegment === "skills" &&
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
                      <span aria-hidden="true" className="shrink-0">
                        {item.icon || item.title.slice(0, 1)}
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

          {view === "skill" && skillSegment === "bundles" ? (
            // 套件分段：列表卡（名/描述/含技能数），点开弹层整套安装（M2/M3 #13）。
            bundlesLoading ? (
              <p className="py-8 text-center text-ui-base text-foreground-subtle">
                {intl.formatMessage({ id: "common.loading" })}
              </p>
            ) : bundlesError ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
                {bundlesError}
              </div>
            ) : bundleItems.length === 0 ? (
              <p className="py-8 text-center text-ui-base text-foreground-subtle">
                {intl.formatMessage({ id: "marketplace.bundles.empty" })}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {bundleItems.map((bundle) => (
                  <BundleCard
                    key={bundle.id}
                    bundle={bundle}
                    onOpen={(id) => setBundleOpenId(id)}
                  />
                ))}
              </div>
            )
          ) : statusLoaded && loggedIn && !loadedOnce ? (
            <p className="py-8 text-center text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "common.loading" })}
            </p>
          ) : (view === "expert" ? expertItems : skillItems).length === 0 ? (
            <p className="py-8 text-center text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "marketplace.empty" })}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {view === "expert"
                ? expertItems.map((agent) => (
                    <ExpertCard
                      key={agent.id}
                      agent={agent}
                      onOpen={(name) => setExpertOpenName(name)}
                    />
                  ))
                : skillItems.map((item) => (
                    <SkillCard
                      key={item.id}
                      item={item}
                      onOpen={(name) => setSkillOpenName(name)}
                      onUse={onCreateTask ? handleSkillStarter : undefined}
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
          skillSelected?.installed && onCreateTask
            ? (item) => handleSkillStarter(item)
            : undefined
        }
        // 详情通道（M2 #2）：宿主不支持时整块隐藏详情区，而不是展示必然失败的加载态。
        detailLoader={skillsMarket.available ? skillsGetDetail : undefined}
      />
      <SkillBundleDialog
        bundleId={bundleOpenId}
        busy={skillsMarket.busy}
        onClose={() => setBundleOpenId(null)}
        detailLoader={skillsGetBundleDetail}
        onInstall={handleBundleInstall}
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
