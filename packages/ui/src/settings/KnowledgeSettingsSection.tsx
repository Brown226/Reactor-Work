/**
 * 知识库设置面板（设置 → 知识库）。
 *
 * 本地知识库的解析/索引/检索都在随桌面端启动的 Python sidecar 里，这里
 * 没有可调的应用级参数：连接地址由主进程自动分配，向量/重排由环境变量
 * 控制。因此本页只展示**引擎状态**与**配置方式**，不收集连通性配置。
 *
 * 公共知识库（WeKnora）不在这里配置：它是一个 MCP 端点，到「设置 → MCP」
 * 添加 Streamable HTTP 服务器即可。
 */
import { useCallback, useEffect, useState } from "react";
import { Database, LoaderCircle, RefreshCw } from "lucide-react";

import { LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER } from "@zcode/shared";

import { Button } from "@/components/ui/button.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { useKnowledgeBases } from "@/knowledge/useKnowledgeBases.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

type EngineStatus = "loading" | "running" | "stopped" | "unsupported";

interface KnowledgeSettingsSectionProps {
  isDesktop?: boolean;
}

export function KnowledgeSettingsSection({ isDesktop = false }: KnowledgeSettingsSectionProps) {
  const { intl } = useZCodeIntl();
  const platform = useOptionalPlatform();
  const [status, setStatus] = useState<EngineStatus>("loading");
  const [agentKbIds, setAgentKbIds] = useState<string[]>([]);
  const {
    bases,
    loading: basesLoading,
    error: basesError,
    refresh: refreshBases,
  } = useKnowledgeBases();
  const [scopeBusy, setScopeBusy] = useState(false);
  const [scopeLoaded, setScopeLoaded] = useState(false);
  const [scopeError, setScopeError] = useState("");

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
      setScopeLoaded(true);
      return;
    }
    const headers = { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token };
    try {
      const settingsResponse = await fetch(`${auth.url}/api/knowledge/owned/settings`, {
        headers,
        signal: AbortSignal.timeout(5000),
      });
      if (!settingsResponse.ok) {
        throw new Error(`HTTP ${settingsResponse.status}`);
      }
      const settingsPayload = (await settingsResponse.json()) as { agentKbIds?: unknown };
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

  useEffect(() => {
    void loadAgentScope();
  }, [loadAgentScope]);

  const toggleAgentBase = useCallback(
    async (id: string) => {
      const allIds = bases.map((base) => base.id);
      const selected = new Set(agentKbIds.length ? agentKbIds : allIds);
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      const nextSelected = [
        ...allIds.filter((kid) => selected.has(kid)),
        ...agentKbIds.filter((kid) => !allIds.includes(kid) && selected.has(kid)),
      ];
      if (nextSelected.length === 0) {
        setScopeError(label("settings.knowledge.agentScopeAtLeastOne"));
        return;
      }
      // 全选等价于「不限制」，存空数组，后续新增的库也会自动包含；历史缺失 ID 不参与全选判定。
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
  const knownScopeIds = new Set(bases.map((base) => base.id));
  const scopeRows = [
    ...bases,
    ...agentKbIds
      .filter((id) => !knownScopeIds.has(id))
      .map((id) => ({ id, name: `${id} (${label("knowledge.scope.unavailable")})` })),
  ];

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
              <Database className="size-4 text-foreground-subtlest" aria-hidden />
              {label("settings.knowledge.engineStatus")}
            </span>
          }
          description={label("settings.knowledge.engineStatusDescription")}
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
                void loadAgentScope();
                void refreshBases();
              }}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              {label("knowledge.local.retry")}
            </Button>
          }
        />
        <SettingsRow
          label={label("settings.knowledge.modelMode")}
          description={label("settings.knowledge.modelModeDescription")}
          control={
            <span className="text-ui-sm text-foreground-subtlest">
              {label("settings.knowledge.keywordMode")} / {label("settings.knowledge.vectorMode")}
            </span>
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          label={label("settings.knowledge.agentScope")}
          description={label("settings.knowledge.agentScopeDescription")}
          control={
            <span className="text-ui-sm text-foreground-subtlest">
              {agentKbIds.length
                ? `${agentKbIds.length}/${bases.length}`
                : label("settings.knowledge.agentScopeAll")}
            </span>
          }
        />
        <div className="space-y-2 border-t border-border px-4 py-3">
          {scopeError || basesError ? (
            <p className="text-ui-xs text-destructive">
              {scopeError || label("settings.knowledge.agentScopeLoadFailed")}
            </p>
          ) : null}
          {basesLoading || !scopeLoaded ? (
            <p className="text-ui-xs text-foreground-subtlest">
              {label("settings.knowledge.agentScopeLoading")}
            </p>
          ) : scopeRows.length === 0 ? (
            <p className="text-ui-xs text-foreground-subtlest">
              {label("settings.knowledge.agentScopeEmpty")}
            </p>
          ) : (
            scopeRows.map((base) => (
              <label key={base.id} className="flex items-center gap-2 text-ui-sm text-foreground">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-brand)]"
                  checked={selectedScopeIds.has(base.id)}
                  disabled={scopeBusy}
                  onChange={() => void toggleAgentBase(base.id)}
                />
                <span className="truncate">{base.name}</span>
              </label>
            ))
          )}
        </div>
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          label={label("settings.knowledge.publicHint")}
          description={label("settings.knowledge.desktopDataHint")}
          control={
            <span className="text-ui-sm text-foreground-subtlest">
              {label("settings.knowledge.mcpTag")}
            </span>
          }
        />
      </SettingsGroupCard>

      {isDesktop ? (
        <p className="px-1 text-ui-sm text-foreground-subtlest">
          {label("knowledge.local.baseDialogHint")}
        </p>
      ) : null}
    </div>
  );
}
