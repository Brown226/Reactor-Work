import { useCallback, useEffect, useRef, useState } from "react";

import { api, setKnowledgeGatewayAuthResolver } from "@/knowledge/kb-api.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useZCodeAgentService } from "@/hooks/useZCodeAgentService.js";
import { logger } from "@/logger.js";

export interface KnowledgeBaseSummary {
  id: string;
  name: string;
}

interface KnowledgeBasesResponse {
  items: Array<{ id?: unknown; name?: unknown }>;
}

function normalizeBases(payload: KnowledgeBasesResponse): KnowledgeBaseSummary[] {
  return payload.items.flatMap((item) =>
    typeof item?.id === "string" && item.id.trim()
      ? [{ id: item.id, name: typeof item.name === "string" ? item.name : item.id }]
      : [],
  );
}

/** 本地知识库列表的唯一读取入口；设置页与 Composer 共用鉴权、加载和刷新语义。 */
export function useKnowledgeBases() {
  const platform = useOptionalPlatform();
  const [bases, setBases] = useState<KnowledgeBaseSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const getAuth = platform?.getLocalKnowledgeGatewayAuth;
      setKnowledgeGatewayAuthResolver(
        getAuth ? async () => getAuth().catch(() => null) : null,
      );
      const result = (await api.listOwnedKnowledgeBases()) as KnowledgeBasesResponse;
      if (requestId !== requestRef.current) return;
      setBases(normalizeBases(result));
    } catch (cause) {
      if (requestId !== requestRef.current) return;
      logger.warn("[knowledge-bases] 读取知识库列表失败", cause);
      setBases([]);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [platform]);

  useEffect(() => {
    void refresh();
    return () => {
      requestRef.current += 1;
    };
  }, [refresh]);

  return { bases, loading, error, refresh };
}

export type SessionKnowledgeScopeSupport = "checking" | "supported" | "unsupported";

/** 旧 CLI 未声明能力时隐藏会话范围意图，避免创建/切换命令反复被拒。 */
export function useSessionKnowledgeScopeSupport(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  enabled: boolean,
): SessionKnowledgeScopeSupport {
  const service = useZCodeAgentService(workspacePath, null, workspaceIdentity);
  const key = `${workspaceIdentity?.trim() ?? ""}\0${workspacePath}`;
  const [state, setState] = useState<{ key: string; supported: boolean } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    const query = service.supportsSessionKnowledgeScope;
    if (typeof query !== "function") {
      setState({ key, supported: false });
      return;
    }
    query
      .call(service, {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      })
      .then(
        (supported) => {
          if (!disposed) setState({ key, supported: supported === true });
        },
        (cause) => {
          logger.warn("[knowledge-bases] 读取会话知识库能力失败", cause);
          if (!disposed) setState({ key, supported: false });
        },
      );
    return () => {
      disposed = true;
    };
  }, [enabled, key, service, workspaceIdentity, workspacePath]);
  return enabled && state?.key === key ? state.supported : "checking";
}
