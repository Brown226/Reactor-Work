/**
 * 知识库设置面板（设置 → 知识库）。
 *
 * 本地知识库的解析/索引/检索都在随桌面端启动的 Python sidecar 里。模型优先
 * 由企业服务端自动下发；未登录或未下发时回退环境变量。本页只展示引擎状态、
 * 模型来源和 Agent 检索范围，不收集 API Key 或连通性配置。
 *
 * 公共知识库（WeKnora）不在这里配置：它是一个 MCP 端点，到「设置 → MCP」
 * 添加 Streamable HTTP 服务器即可。
 */
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, LoaderCircle, RefreshCw } from "lucide-react";

import { LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER } from "@zcode/shared";

import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { cn } from "@/components/lib/utils.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { setPendingSettingsSection } from "@/lib/settingsNavigation.js";
import { logger } from "@/logger.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

type EngineStatus = "loading" | "running" | "stopped" | "unsupported";

interface KnowledgeBaseSummary {
  id: string;
  name: string;
}

interface KnowledgeModelSummary {
  embeddingCount: number;
  rerankCount: number;
  source: "server" | "env";
}

interface KnowledgeSettingsSectionProps {
  isDesktop?: boolean;
}

export function KnowledgeSettingsSection({ isDesktop = false }: KnowledgeSettingsSectionProps) {
  const { intl } = useZCodeIntl();
  const platform = useOptionalPlatform();
  const services = useOptionalServices();
  const [status, setStatus] = useState<EngineStatus>("loading");
  const [bases, setBases] = useState<KnowledgeBaseSummary[]>([]);
  const [agentKbIds, setAgentKbIds] = useState<string[]>([]);
  const [scopeLoaded, setScopeLoaded] = useState(false);
  const [scopeBusy, setScopeBusy] = useState(false);
  const [scopeError, setScopeError] = useState("");
  const [modelSummary, setModelSummary] = useState<KnowledgeModelSummary | null>(null);
  const [modelSyncFailed, setModelSyncFailed] = useState(false);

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

  const loadAgentScope = useCallback(async () => {
    const auth = await gatewayAuth();
    if (!auth?.url) {
      setModelSummary(null);
      setScopeLoaded(true);
      return;
    }
    const headers = { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token };
    try {
      const [basesResponse, settingsResponse, modelsResponse] = await Promise.all([
        fetch(`${auth.url}/api/knowledge/owned/bases`, {
          headers,
          signal: AbortSignal.timeout(5000),
        }),
        fetch(`${auth.url}/api/knowledge/owned/settings`, {
          headers,
          signal: AbortSignal.timeout(5000),
        }),
        fetch(`${auth.url}/api/knowledge/owned/models`, {
          headers,
          signal: AbortSignal.timeout(5000),
        }),
      ]);
      if (!basesResponse.ok || !settingsResponse.ok || !modelsResponse.ok) {
        throw new Error(
          `HTTP ${basesResponse.status}/${settingsResponse.status}/${modelsResponse.status}`,
        );
      }
      const basesPayload = (await basesResponse.json()) as { bases?: KnowledgeBaseSummary[] };
      const settingsPayload = (await settingsResponse.json()) as { agentKbIds?: unknown };
      const modelsPayload = (await modelsResponse.json()) as Partial<KnowledgeModelSummary>;
      setModelSummary({
        embeddingCount: Number(modelsPayload.embeddingCount) || 0,
        rerankCount: Number(modelsPayload.rerankCount) || 0,
        source: modelsPayload.source === "server" ? "server" : "env",
      });
      setBases(basesPayload.bases ?? []);
      setAgentKbIds(
        Array.isArray(settingsPayload.agentKbIds)
          ? settingsPayload.agentKbIds.map((id) => String(id))
          : [],
      );
      setScopeError("");
    } catch (error) {
      logger.warn("[knowledge-settings] 读取 Agent 检索范围失败", error);
      setScopeError(label("settings.knowledge.agentScopeLoadFailed"));
    } finally {
      setScopeLoaded(true);
    }
  }, [gatewayAuth, label]);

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
    await loadAgentScope();
  }, [loadAgentScope, services]);

  useEffect(() => {
    void syncAndLoad();
  }, [syncAndLoad]);

  const toggleAgentBase = useCallback(
    async (id: string) => {
      const allIds = bases.map((base) => base.id);
      const selected = new Set(agentKbIds.length ? agentKbIds : allIds);
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      const nextSelected = allIds.filter((kid) => selected.has(kid));
      if (nextSelected.length === 0) {
        setScopeError(label("settings.knowledge.agentScopeAtLeastOne"));
        return;
      }
      // 全选等价于「不限制」，存空数组，后续新增的库也会自动包含。
      const payload = nextSelected.length === allIds.length ? [] : nextSelected;
      const auth = await gatewayAuth();
      if (!auth?.url) {
        setScopeError(label("settings.knowledge.agentScopeLoadFailed"));
        return;
      }
      setScopeBusy(true);
      setScopeError("");
      try {
        const response = await fetch(`${auth.url}/api/knowledge/owned/settings`, {
          method: "PUT",
          headers: {
            [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ agentKbIds: payload }),
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = (await response.json()) as { agentKbIds?: unknown };
        setAgentKbIds(
          Array.isArray(result.agentKbIds) ? result.agentKbIds.map((kid) => String(kid)) : payload,
        );
      } catch (error) {
        logger.warn("[knowledge-settings] 保存 Agent 检索范围失败", error);
        setScopeError(label("settings.knowledge.agentScopeSaveFailed"));
      } finally {
        setScopeBusy(false);
      }
    },
    [agentKbIds, bases, gatewayAuth, label],
  );

  const selectedScopeIds = new Set(agentKbIds.length ? agentKbIds : bases.map((base) => base.id));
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
      <SettingsGroupCard>
        <SettingsRow
          label={
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  "size-2 rounded-full",
                  status === "running"
                    ? "bg-success"
                    : status === "stopped"
                      ? "bg-warning"
                      : "bg-foreground-subtlest",
                )}
                aria-hidden
              />
              {label("settings.knowledge.engineStatus")}
            </span>
          }
          description={label("settings.knowledge.engineStatusHint")}
          detail={
            <span className="flex items-center gap-2 text-ui-xs text-foreground-subtle">
              {status === "loading" ? (
                <LoaderCircle className="size-3 animate-spin" aria-hidden />
              ) : null}
              {statusText}
            </span>
          }
          control={
            <Button
              size="sm"
              variant="ghost"
              disabled={status === "loading"}
              onClick={() => {
                void probe();
                void syncAndLoad();
              }}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              {label("knowledge.local.retry")}
            </Button>
          }
        />
      </SettingsGroupCard>

      {modelSyncFailed ? (
        <p className="px-1 text-ui-sm text-destructive">
          {label("settings.knowledge.modelSyncFailed")}
        </p>
      ) : null}

      <SettingsGroupCard>
        <SettingsRow
          label={label("settings.knowledge.agentScope")}
          description={label("settings.knowledge.agentScopeHint")}
          control={
            <span className="text-ui-sm text-foreground-subtlest">
              {agentKbIds.length
                ? `${agentKbIds.length}/${bases.length}`
                : label("settings.knowledge.agentScopeAll")}
            </span>
          }
        />
        <div className="space-y-2 border-t border-border px-4 py-3">
          {scopeError ? <p className="text-ui-xs text-destructive">{scopeError}</p> : null}
          {!scopeLoaded ? (
            <p className="text-ui-xs text-foreground-subtlest">
              {label("settings.knowledge.agentScopeLoading")}
            </p>
          ) : bases.length === 0 ? (
            <div className="space-y-3 py-2">
              <p className="text-ui-base text-foreground">
                {label("settings.knowledge.agentScopeEmpty")}
              </p>
              <p className="text-ui-sm leading-6 text-foreground-subtle">
                {label("settings.knowledge.agentScopeEmptyHint")}
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-1">
                {bases.map((base) => (
                  <label
                    key={base.id}
                    className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5 text-ui-base text-foreground transition-colors hover:bg-surface-hover"
                  >
                    <Checkbox
                      checked={selectedScopeIds.has(base.id)}
                      disabled={scopeBusy || !scopeLoaded}
                      onCheckedChange={() => void toggleAgentBase(base.id)}
                    />
                    <span className="min-w-0 flex-1 truncate">{base.name}</span>
                    {selectedScopeIds.has(base.id) ? (
                      <Check className="size-4 shrink-0 text-foreground-subtlest" aria-hidden />
                    ) : null}
                  </label>
                ))}
              </div>
              {scopeBusy ? (
                <p className="flex items-center gap-2 px-2 pt-1 text-ui-xs text-foreground-subtle">
                  <LoaderCircle className="size-3 animate-spin" aria-hidden />
                  {label("settings.knowledge.agentScopeSaving")}
                </p>
              ) : null}
            </>
          )}
        </div>
      </SettingsGroupCard>

      <SettingsGroupCard>
        <Collapsible>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="group flex w-full items-center justify-between gap-4 px-4 py-3 text-left text-ui-base font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
            >
              {label("settings.knowledge.details")}
              <ChevronDown
                className="size-4 shrink-0 text-foreground-subtle transition-transform group-data-[state=open]:rotate-180"
                aria-hidden
              />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="border-t border-border">
              <SettingsRow
                label={label("settings.knowledge.modelMode")}
                description={label("settings.knowledge.modelModeDescription")}
                control={
                  <span className="text-ui-sm text-foreground-subtlest">
                    {label(
                      hasVectorModel
                        ? "settings.knowledge.vectorMode"
                        : "settings.knowledge.keywordMode",
                    )}
                  </span>
                }
              />
              <SettingsRow
                label={label("settings.knowledge.modelSource")}
                description={label("settings.knowledge.modelSourceDescription")}
                control={
                  <span className="text-ui-sm text-foreground-subtlest">
                    {modelSummary
                      ? hasVectorModel
                        ? modelSummary.source === "server"
                          ? label("settings.knowledge.serverSource")
                          : label("settings.knowledge.envSource")
                        : label("settings.knowledge.notConfigured")
                      : label("settings.knowledge.notConfigured")}
                  </span>
                }
              />
              <SettingsRow
                label={label("settings.knowledge.modelCounts")}
                control={
                  <span className="text-ui-sm text-foreground-subtlest">
                    {modelSummary
                      ? `${modelSummary.embeddingCount} ${label("settings.knowledge.embeddingUnit")} / ${modelSummary.rerankCount} ${label("settings.knowledge.rerankUnit")}`
                      : label("settings.knowledge.notConfigured")}
                  </span>
                }
              />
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
          </CollapsibleContent>
        </Collapsible>
      </SettingsGroupCard>

      {isDesktop ? (
        <p className="px-1 text-ui-sm text-foreground-subtlest">
          {label("knowledge.local.baseDialogHint")}
        </p>
      ) : null}
    </div>
  );
}
