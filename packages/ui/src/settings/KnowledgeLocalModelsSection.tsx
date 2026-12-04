/**
 * 知识库本地模型配置（设置 → 知识库 → 本地模型）。
 *
 * ## 为什么单独配一套，不复用 provider
 *
 * 向量模型和重排序模型直接决定索引维度与检索质量：
 * - 向量维度写错 → 索引空间不匹配 → 检索直接失效
 * - 换向量模型 → 已建索引全部作废，必须重建
 *
 * provider 体系不区分「文本/向量」，靠名字猜会把 embedding 混进聊天模型列表；
 * 而这里需要用户显式确认端点和维度。因此单独一份表单，凭据也只存这一份，
 * 与「模型设置」里的 provider 互不影响。
 *
 * ## 优先级
 *
 * 本地配置 > 企业服务端下发目录。服务端每次同步不会覆盖这里——
 * 否则用户会看到「配了但不生效」。
 */
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, LoaderCircle, Trash2 } from "lucide-react";

import { LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER } from "@zcode/shared";

import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

/** 一条本地模型配置；kind 决定它出现在向量还是重排序区块。 */
interface LocalKbModel {
  kind: "embedding" | "rerank";
  name: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  dimension?: number;
}

const EMPTY_EMBEDDING: LocalKbModel = {
  kind: "embedding",
  name: "",
  model: "",
  baseUrl: "",
  apiKey: "",
};
const EMPTY_RERANK: LocalKbModel = {
  kind: "rerank",
  name: "",
  model: "",
  baseUrl: "",
  apiKey: "",
};

function isConfigured(entry: LocalKbModel): boolean {
  return Boolean(entry.name.trim() && entry.model.trim() && entry.baseUrl.trim());
}

export function KnowledgeLocalModelsSection(): React.JSX.Element {
  const { intl } = useZCodeIntl();
  const platform = useOptionalPlatform();
  const [open, setOpen] = useState(false);
  const [embedding, setEmbedding] = useState<LocalKbModel>(EMPTY_EMBEDDING);
  const [rerank, setRerank] = useState<LocalKbModel>(EMPTY_RERANK);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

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

  /** 从 sidecar 的模型列表里回填当前已保存的本地条目（source=local）。 */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const auth = await gatewayAuth();
      if (!auth?.url || cancelled) return;
      try {
        const response = await fetch(`${auth.url}/api/knowledge/owned/models`, {
          headers: { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token },
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return;
        const payload = (await response.json()) as {
          models?: Array<Record<string, unknown>>;
          rerankModels?: Array<Record<string, unknown>>;
        };
        if (cancelled) return;
        const pick = (rows: Array<Record<string, unknown>> | undefined, kind: "embedding" | "rerank") => {
          const hit = (rows ?? []).find((row) => String(row["source"] ?? "") === "local");
          if (!hit) return null;
          return {
            kind,
            name: String(hit["name"] ?? ""),
            model: String(hit["model"] ?? ""),
            baseUrl: String(hit["baseUrl"] ?? hit["base_url"] ?? ""),
            apiKey: "",
            ...(typeof hit["dimension"] === "number" ? { dimension: hit["dimension"] } : {}),
          } satisfies LocalKbModel;
        };
        const emb = pick(payload.models, "embedding");
        const rrk = pick(payload.rerankModels, "rerank");
        if (emb) setEmbedding(emb);
        if (rrk) setRerank(rrk);
      } catch (loadError) {
        logger.warn("[knowledge-local-models] 读取本地模型配置失败", loadError);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [gatewayAuth]);

  const save = useCallback(
    async (next: { embedding?: LocalKbModel; rerank?: LocalKbModel }) => {
      const auth = await gatewayAuth();
      if (!auth?.url) {
        setError(label("settings.knowledge.modelSaveUnavailable"));
        return;
      }
      setSaving(true);
      setError("");
      setNotice("");
      try {
        const entries = [next.embedding ?? embedding, next.rerank ?? rerank]
          .filter(isConfigured)
          .map((entry) => ({
            kind: entry.kind,
            name: entry.name.trim(),
            model: entry.model.trim(),
            baseUrl: entry.baseUrl.trim(),
            apiKey: entry.apiKey.trim(),
            ...(entry.dimension ? { dimension: entry.dimension } : {}),
          }));
        const response = await fetch(`${auth.url}/api/knowledge/owned/kb-models`, {
          method: "PUT",
          headers: {
            [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token,
            "content-type": "application/json",
          },
          body: JSON.stringify({ models: entries }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new Error(`HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ""}`);
        }
        // 换向量模型会让已有索引失效：明确告诉用户下一步要做什么，
        // 避免「保存了但检索结果不对」的困惑。
        setNotice(
          isConfigured(next.embedding ?? embedding)
            ? label("settings.knowledge.localModelsSavedRebuild")
            : label("settings.knowledge.localModelsSaved"),
        );
      } catch (saveError) {
        logger.warn("[knowledge-local-models] 保存失败", saveError);
        setError(saveError instanceof Error ? saveError.message : String(saveError));
      } finally {
        setSaving(false);
      }
    },
    [embedding, gatewayAuth, label, rerank],
  );

  const clear = useCallback(async () => {
    setEmbedding(EMPTY_EMBEDDING);
    setRerank(EMPTY_RERANK);
    await save({ embedding: EMPTY_EMBEDDING, rerank: EMPTY_RERANK });
  }, [save]);

  const renderField = (
    entry: LocalKbModel,
    patch: (next: Partial<LocalKbModel>) => void,
    options: { key: string; label: string; placeholder: string; type?: string; mono?: boolean },
  ) => (
    <label className="flex flex-col gap-1" key={options.key}>
      <span className="text-ui-xs text-foreground-subtle">{options.label}</span>
      <input
        className={cn(
          "h-8 rounded-md border border-input bg-input/20 px-2 text-ui-sm text-foreground outline-none",
          options.mono && "font-mono",
        )}
        onChange={(event) => {
          const value = event.target.value;
          if (options.key === "dimension") {
            const parsed = Number(value);
            patch({ dimension: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined });
          } else {
            patch({ [options.key]: value } as Partial<LocalKbModel>);
          }
        }}
        placeholder={options.placeholder}
        type={options.type ?? "text"}
        value={
          options.key === "dimension"
            ? (entry.dimension ?? "")
            : String((entry as unknown as Record<string, unknown>)[options.key] ?? "")
        }
      />
    </label>
  );

  const configured = isConfigured(embedding) || isConfigured(rerank);

  return (
    <div className="rounded-xl border border-border bg-surface">
      <Collapsible onOpenChange={setOpen} open={open}>
        <CollapsibleTrigger asChild>
          <button
            className="group flex w-full items-center justify-between gap-4 px-4 py-3 text-left text-ui-base font-medium text-foreground transition-colors hover:bg-surface-hover"
            type="button"
          >
            <span className="flex items-center gap-2">
              {label("settings.knowledge.localModels")}
              {configured ? (
                <span className="rounded-full bg-success-surface px-2 py-0.5 text-[10px] text-success-surface-foreground">
                  {label("settings.knowledge.localModelsActive")}
                </span>
              ) : null}
            </span>
            <ChevronDown
              className="size-4 shrink-0 text-foreground-subtle transition-transform group-data-[state=open]:rotate-180"
              aria-hidden
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="space-y-4 border-t border-border px-4 py-4">
            <p className="text-ui-xs leading-relaxed text-foreground-subtle">
              {label("settings.knowledge.localModelsHint")}
            </p>

            <section className="space-y-2">
              <h4 className="text-ui-sm font-medium text-foreground">
                {label("settings.knowledge.localEmbedding")}
              </h4>
              <div className="grid grid-cols-2 gap-2">
                {renderField(embedding, (next) => setEmbedding((prev) => ({ ...prev, ...next })), {
                  key: "name",
                  label: label("settings.knowledge.localModelName"),
                  placeholder: "bge-m3",
                })}
                {renderField(embedding, (next) => setEmbedding((prev) => ({ ...prev, ...next })), {
                  key: "model",
                  label: label("settings.knowledge.localModelId"),
                  placeholder: "BAAI/bge-m3",
                })}
                {renderField(embedding, (next) => setEmbedding((prev) => ({ ...prev, ...next })), {
                  key: "baseUrl",
                  label: "Base URL",
                  placeholder: "https://api.example.com/v1",
                })}
                {renderField(embedding, (next) => setEmbedding((prev) => ({ ...prev, ...next })), {
                  key: "apiKey",
                  label: "API Key",
                  placeholder: "sk-...",
                  type: "password",
                })}
                {renderField(embedding, (next) => setEmbedding((prev) => ({ ...prev, ...next })), {
                  key: "dimension",
                  label: label("settings.knowledge.localDimension"),
                  placeholder: "1024",
                  type: "number",
                })}
              </div>
            </section>

            <section className="space-y-2">
              <h4 className="text-ui-sm font-medium text-foreground">
                {label("settings.knowledge.localRerank")}
              </h4>
              <div className="grid grid-cols-2 gap-2">
                {renderField(rerank, (next) => setRerank((prev) => ({ ...prev, ...next })), {
                  key: "name",
                  label: label("settings.knowledge.localModelName"),
                  placeholder: "bge-reranker-v2-m3",
                })}
                {renderField(rerank, (next) => setRerank((prev) => ({ ...prev, ...next })), {
                  key: "model",
                  label: label("settings.knowledge.localModelId"),
                  placeholder: "BAAI/bge-reranker-v2-m3",
                })}
                {renderField(rerank, (next) => setRerank((prev) => ({ ...prev, ...next })), {
                  key: "baseUrl",
                  label: "Base URL",
                  placeholder: "https://api.example.com/v1",
                })}
                {renderField(rerank, (next) => setRerank((prev) => ({ ...prev, ...next })), {
                  key: "apiKey",
                  label: "API Key",
                  placeholder: "sk-...",
                  type: "password",
                })}
              </div>
            </section>

            {error ? <p className="text-ui-xs text-destructive">{error}</p> : null}
            {notice ? <p className="text-ui-xs text-success">{notice}</p> : null}

            <div className="flex items-center gap-2">
              <Button disabled={saving} onClick={() => void save({})} size="sm">
                {saving ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
                ) : null}
                {label("settings.knowledge.localModelsSave")}
              </Button>
              {configured ? (
                <Button
                  disabled={saving}
                  onClick={() => void clear()}
                  size="sm"
                  variant="ghost"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  {label("settings.knowledge.localModelsClear")}
                </Button>
              ) : null}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
