/**
 * 知识库设置面板（设置 → 知识库）。
 *
 * 本地知识库的解析/索引/检索都在随桌面端启动的 Python sidecar 里。模型优先
 * 由企业服务端自动下发；未登录或未下发时回退环境变量。本页只展示引擎状态和
 * 默认模型选择；Agent 检索哪些库由输入框下方的「知识库」勾选决定
 * （每次发送随消息下发），设置页不再提供全局范围。
 *
 * 公共知识库（WeKnora）不在这里配置：它是一个 MCP 端点，到「设置 → MCP」
 * 添加 Streamable HTTP 服务器即可。
 */
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";

import { LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER } from "@zcode/shared";

import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { setPendingSettingsSection } from "@/lib/settingsNavigation.js";
import { logger } from "@/logger.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { KnowledgeLocalModelsSection } from "@/settings/KnowledgeLocalModelsSection.js";
import { syncLocalChatModels } from "@/knowledge/localChatModels.js";

type EngineStatus = "loading" | "running" | "stopped" | "unsupported";

interface KnowledgeModelSummary {
  embeddingCount: number;
  rerankCount: number;
}

/** 可选的单个模型条目（`name` 是 registry 主键，写回时用它）。 */
interface KnowledgeModelOption {
  name: string;
  displayName: string;
  /** embedding 才有；rerank 为 undefined。 */
  dimension?: number;
}

interface KnowledgeSettingsSectionProps {
  isDesktop?: boolean;
}

/**
 * 把网关返回的模型数组规整成下拉选项。
 *
 * sidecar 的字段是 snake_case（`display_name` / `dimension`），这里统一成 camelCase；
 * 任何缺 `name` 的条目直接丢弃——写回时 registry 主键就是 `name`，没有它无法保存。
 */
function toModelOptions(raw: unknown): KnowledgeModelOption[] {
  if (!Array.isArray(raw)) return [];
  const out: KnowledgeModelOption[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name) continue;
    const displayName =
      typeof row.display_name === "string" && row.display_name.trim()
        ? row.display_name.trim()
        : typeof row.displayName === "string" && row.displayName.trim()
          ? row.displayName.trim()
          : name;
    const dimension = Number(row.dimension);
    out.push({
      name,
      displayName,
      ...(Number.isFinite(dimension) && dimension > 0 ? { dimension } : {}),
    });
  }
  return out;
}

export function KnowledgeSettingsSection({ isDesktop = false }: KnowledgeSettingsSectionProps) {
  const { intl } = useZCodeIntl();
  const platform = useOptionalPlatform();
  const services = useOptionalServices();
  const [status, setStatus] = useState<EngineStatus>("loading");
  const [modelSummary, setModelSummary] = useState<KnowledgeModelSummary | null>(null);
  const [modelSyncFailed, setModelSyncFailed] = useState(false);
  const [embeddingOptions, setEmbeddingOptions] = useState<KnowledgeModelOption[]>([]);
  const [rerankOptions, setRerankOptions] = useState<KnowledgeModelOption[]>([]);
  const [chatOptions, setChatOptions] = useState<KnowledgeModelOption[]>([]);
  /** sidecar 里已保存的默认值（registry name，空串表示未显式指定）。 */
  const [defaultEmbeddingModel, setDefaultEmbeddingModel] = useState("");
  const [defaultRerankModel, setDefaultRerankModel] = useState("");
  /** 知识库聊天模型（问答/摘要）；空串表示跟随 Agent 全局默认。 */
  const [defaultChatModel, setDefaultChatModel] = useState("");
  /** 实际生效的 embedding（未显式指定时是目录里的第一个）。 */
  const [effectiveEmbeddingModel, setEffectiveEmbeddingModel] = useState("");
  const [modelSaving, setModelSaving] = useState(false);
  const [modelError, setModelError] = useState("");
  /** 切换 embedding 后提示需要重建索引，避免用户以为立刻生效。 */
  const [modelChangedHint, setModelChangedHint] = useState(false);

  const label = useCallback((id: string) => intl.formatMessage({ id }), [intl]);

  const gatewayAuth = useCallback(async () => {
    const getAuth = platform?.getLocalKnowledgeGatewayAuth;
    if (!getAuth) return null;
    try {
      return await getAuth();
    } catch {
      return null;
    }
  }, [platform]);

  const loadModels = useCallback(async () => {
    const auth = await gatewayAuth();
    if (!auth?.url) {
      setModelSummary(null);
      return;
    }
    // 先同步本地供应商的聊天模型，再读列表（2026-12-04）。
    // sidecar 空闲 5 分钟会退出、下次请求重新拉起，进程内的聊天模型随之丢失；
    // 只在 KnowledgeView 挂载时同步一次，用户再进设置页就看到「没有可用聊天模型」。
    // 放在读取前同步，等于每次进页面都自愈。
    const providerSettingsService = services?.providerSettingsService;
    if (providerSettingsService) {
      await syncLocalChatModels(providerSettingsService);
    }
    const headers = { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token };
    try {
      const [settingsResponse, modelsResponse] = await Promise.all([
        fetch(`${auth.url}/api/knowledge/owned/settings`, {
          headers,
          signal: AbortSignal.timeout(5000),
        }),
        fetch(`${auth.url}/api/knowledge/owned/models`, {
          headers,
          signal: AbortSignal.timeout(5000),
        }),
      ]);
      if (!settingsResponse.ok || !modelsResponse.ok) {
        throw new Error(`HTTP ${settingsResponse.status}/${modelsResponse.status}`);
      }
      const settingsPayload = (await settingsResponse.json()) as {
        defaultEmbeddingModel?: unknown;
        defaultRerankModel?: unknown;
        effectiveEmbeddingModel?: unknown;
        chatModel?: unknown;
      };
      const modelsPayload = (await modelsResponse.json()) as Partial<KnowledgeModelSummary> & {
        models?: unknown;
        rerankModels?: unknown;
        chatModels?: unknown;
      };
      setModelSummary({
        embeddingCount: Number(modelsPayload.embeddingCount) || 0,
        rerankCount: Number(modelsPayload.rerankCount) || 0,
      });
      setEmbeddingOptions(toModelOptions(modelsPayload.models));
      setRerankOptions(toModelOptions(modelsPayload.rerankModels));
      setChatOptions(toModelOptions(modelsPayload.chatModels));
      setDefaultEmbeddingModel(
        typeof settingsPayload.defaultEmbeddingModel === "string"
          ? settingsPayload.defaultEmbeddingModel
          : "",
      );
      setDefaultRerankModel(
        typeof settingsPayload.defaultRerankModel === "string"
          ? settingsPayload.defaultRerankModel
          : "",
      );
      setDefaultChatModel(
        typeof settingsPayload.chatModel === "string" ? settingsPayload.chatModel : "",
      );
      setEffectiveEmbeddingModel(
        typeof settingsPayload.effectiveEmbeddingModel === "string"
          ? settingsPayload.effectiveEmbeddingModel
          : "",
      );
    } catch (error) {
      logger.warn("[knowledge-settings] 读取知识库模型设置失败", error);
    }
  }, [gatewayAuth, services?.providerSettingsService]);

  /**
   * 进入本页时先拉一次服务端模型目录，再读 sidecar 的实际模型。
   *
   * 登录成功只在启动/登录时同步一次；管理员后补 embedding/rerank 后，
   * 已登录客户端不会自动感知。知识库页是用户最可能检查模型的地方，
   * 因此在这里补一次同步，失败时保留 sidecar 上一次配置并明确提示。
   */
  const syncAndLoad = useCallback(async () => {
    const reactorServer = services?.reactorServerService;
    let failed = false;
    if (reactorServer) {
      try {
        await reactorServer.syncModels();
      } catch (error) {
        logger.warn("[knowledge-settings] 同步服务端知识模型失败", error);
        failed = true;
      }
    }
    setModelSyncFailed(failed);
    await loadModels();
  }, [loadModels, services]);

  useEffect(() => {
    void syncAndLoad();
  }, [syncAndLoad]);

  /**
   * 保存默认模型选择。
   *
   * 写回 sidecar 的 app_setting，成功后才把 UI 状态更新为服务端返回值——避免
   * 「界面显示已切换、实际没存进去」的假成功。切换 embedding 后给出重建索引提示：
   * 向量空间变了，旧索引必须显式重建才能生效（spec §8.3）。
   */
  const saveDefaultModels = useCallback(
    async (next: { embedding?: string; rerank?: string; chat?: string }) => {
      const auth = await gatewayAuth();
      if (!auth?.url) {
        setModelError(label("settings.knowledge.modelSaveUnavailable"));
        return;
      }
      setModelSaving(true);
      setModelError("");
      try {
        const body: Record<string, string> = {};
        if (next.embedding !== undefined) body.defaultEmbeddingModel = next.embedding;
        if (next.rerank !== undefined) body.defaultRerankModel = next.rerank;
        // 聊天模型沿用 sidecar 既有的 chatModel 字段（库设置里也写这一份）。
        if (next.chat !== undefined) body.chatModel = next.chat;
        const response = await fetch(`${auth.url}/api/knowledge/owned/settings`, {
          method: "PUT",
          headers: {
            [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new Error(`HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ""}`);
        }
        const payload = (await response.json()) as {
          defaultEmbeddingModel?: unknown;
          defaultRerankModel?: unknown;
          effectiveEmbeddingModel?: unknown;
          chatModel?: unknown;
        };
        setDefaultEmbeddingModel(
          typeof payload.defaultEmbeddingModel === "string" ? payload.defaultEmbeddingModel : "",
        );
        setDefaultRerankModel(
          typeof payload.defaultRerankModel === "string" ? payload.defaultRerankModel : "",
        );
        setEffectiveEmbeddingModel(
          typeof payload.effectiveEmbeddingModel === "string"
            ? payload.effectiveEmbeddingModel
            : "",
        );
        if (next.chat !== undefined) {
          setDefaultChatModel(typeof payload.chatModel === "string" ? payload.chatModel : "");
        }
        if (next.embedding !== undefined) setModelChangedHint(true);
      } catch (error) {
        logger.warn("[knowledge-settings] 保存默认模型失败", error);
        setModelError(
          error instanceof Error && error.message
            ? error.message
            : label("settings.knowledge.modelSaveFailed"),
        );
      } finally {
        setModelSaving(false);
      }
    },
    [gatewayAuth, label],
  );

  const hasVectorModel = Boolean(modelSummary && modelSummary.embeddingCount > 0);

  const probe = useCallback(async () => {
    setStatus("loading");
    const getAuth = platform?.getLocalKnowledgeGatewayAuth;
    if (!getAuth) {
      setStatus("unsupported");
      return;
    }
    try {
      const auth = await getAuth();
      if (!auth?.url) {
        setStatus("stopped");
        return;
      }
      const response = await fetch(`${auth.url}/healthz`, {
        signal: AbortSignal.timeout(3000),
      });
      setStatus(response.ok ? "running" : "stopped");
    } catch {
      setStatus("stopped");
    }
  }, [platform]);

  useEffect(() => {
    void probe();
  }, [probe]);

  const statusText =
    status === "running"
      ? label("settings.knowledge.engineRunning")
      : status === "stopped"
        ? label("settings.knowledge.engineStopped")
        : status === "unsupported"
          ? label("settings.knowledge.notConfigured")
          : label("settings.knowledge.loading");

  return (
    <div className="space-y-6">
      {modelSyncFailed ? (
        <p className="px-1 text-ui-sm text-destructive">
          {label("settings.knowledge.modelSyncFailed")}
        </p>
      ) : null}

      <SettingsGroupCard>
        {/*
          引擎状态降级为卡片内一行（2026-12-06）：健康态用细字，异常态用语义色高亮；
          刷新入口仍在本行右端，不占顶部横幅。
        */}
        <div className="flex items-center gap-3 border-b border-border px-4 py-2.5">
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              status === "running"
                ? "bg-success"
                : status === "stopped"
                  ? "bg-warning"
                  : "bg-foreground-subtlest",
            )}
            aria-hidden
          />
          <span className="min-w-0 flex-1 truncate text-ui-base text-foreground">
            {label("settings.knowledge.engineStatus")}
          </span>
          <span className="shrink-0 text-ui-sm text-foreground-subtle">
            {status === "running"
              ? `${statusText} · ${label(
                  hasVectorModel
                    ? "settings.knowledge.vectorMode"
                    : "settings.knowledge.keywordMode",
                )}`
              : statusText}
          </span>
          <button
            aria-label={label("knowledge.local.retry")}
            className="shrink-0 rounded-md p-1.5 text-foreground-subtle transition-colors hover:bg-surface-hover hover:text-foreground disabled:opacity-40"
            disabled={status === "loading"}
            onClick={() => {
              void probe();
              void syncAndLoad();
            }}
            title={label("knowledge.local.retry")}
            type="button"
          >
            <RefreshCw
              className={cn("size-3.5", status === "loading" && "animate-spin")}
              aria-hidden
            />
          </button>
        </div>

        {/*
          本地向量/重排序模型：与 provider 分开配，凭据只存这一份。
          保存后走 syncAndLoad：下面的列表请求本身会触发 Host 重新投影模型并下发，
          于是本地条目立刻出现在「默认模型」下拉里。
        */}
        <KnowledgeLocalModelsSection onSaved={() => void syncAndLoad()} />

        {/* 默认模型常展开（2026-12-06）：折叠后用户找不到在哪改。 */}
        <div className="border-t border-border px-4 py-3 text-ui-base font-medium text-foreground">
          {label("settings.knowledge.defaultModels")}
        </div>
        <div className="border-t border-border">
          <SettingsRow
            label={label("settings.knowledge.defaultEmbedding")}
            description={
              embeddingOptions.length === 0
                ? label("settings.knowledge.embeddingMissingHint")
                : modelChangedHint
                  ? label("settings.knowledge.modelRebuildHint")
                  : label("settings.knowledge.defaultEmbeddingHint")
            }
            control={
              <select
                aria-label={label("settings.knowledge.defaultEmbedding")}
                className="h-8 w-52 rounded-md border border-input bg-input/20 px-2 text-ui-sm text-foreground outline-none disabled:opacity-50"
                disabled={modelSaving || embeddingOptions.length === 0}
                onChange={(event) => {
                  void saveDefaultModels({ embedding: event.target.value });
                }}
                value={defaultEmbeddingModel || effectiveEmbeddingModel}
              >
                {embeddingOptions.length === 0 ? (
                  <option value="">{label("settings.knowledge.notConfigured")}</option>
                ) : null}
                {embeddingOptions.map((option) => (
                  <option key={option.name} value={option.name}>
                    {option.displayName}
                    {option.dimension ? `（${option.dimension} 维）` : ""}
                  </option>
                ))}
              </select>
            }
          />
          <SettingsRow
            label={label("settings.knowledge.defaultRerank")}
            description={
              rerankOptions.length === 0
                ? label("settings.knowledge.rerankMissingHint")
                : label("settings.knowledge.defaultRerankHint")
            }
            control={
              <select
                aria-label={label("settings.knowledge.defaultRerank")}
                className="h-8 w-52 rounded-md border border-input bg-input/20 px-2 text-ui-sm text-foreground outline-none disabled:opacity-50"
                disabled={modelSaving || rerankOptions.length === 0}
                onChange={(event) => {
                  void saveDefaultModels({ rerank: event.target.value });
                }}
                value={defaultRerankModel}
              >
                <option value="">
                  {rerankOptions.length === 0
                    ? label("settings.knowledge.notConfigured")
                    : label("settings.knowledge.rerankAuto")}
                </option>
                {rerankOptions.map((option) => (
                  <option key={option.name} value={option.name}>
                    {option.displayName}
                  </option>
                ))}
              </select>
            }
          />
          <SettingsRow
            label={label("settings.knowledge.defaultChat")}
            description={
              chatOptions.length === 0
                ? label("settings.knowledge.chatMissingHint")
                : label("settings.knowledge.defaultChatHint")
            }
            control={
              <select
                aria-label={label("settings.knowledge.defaultChat")}
                className="h-8 w-52 rounded-md border border-input bg-input/20 px-2 text-ui-sm text-foreground outline-none disabled:opacity-50"
                disabled={modelSaving || chatOptions.length === 0}
                onChange={(event) => {
                  void saveDefaultModels({ chat: event.target.value });
                }}
                value={defaultChatModel}
              >
                <option value="">
                  {chatOptions.length === 0
                    ? label("settings.knowledge.notConfigured")
                    : label("settings.knowledge.chatAuto")}
                </option>
                {chatOptions.map((option) => (
                  <option key={option.name} value={option.name}>
                    {option.displayName}
                  </option>
                ))}
              </select>
            }
          />
          {modelError ? (
            <p className="border-t border-border px-4 py-2 text-ui-xs text-destructive">
              {modelError}
            </p>
          ) : null}
          <SettingsRow
            label={label("settings.knowledge.publicHint")}
            description={label("settings.knowledge.desktopDataHint")}
            control={
              <Button
                size="sm"
                variant="ghost"
                className="-mr-2 gap-1"
                onClick={() => setPendingSettingsSection("mcp")}
              >
                {label("settings.knowledge.mcpTag")}
                <ArrowUpRight className="size-3.5" aria-hidden />
              </Button>
            }
          />
        </div>
      </SettingsGroupCard>

      {isDesktop ? (
        <p className="px-1 text-ui-sm text-foreground-subtlest">
          {label("knowledge.local.baseDialogHint")}
        </p>
      ) : null}
    </div>
  );
}
