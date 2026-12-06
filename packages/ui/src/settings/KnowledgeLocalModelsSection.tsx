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
 * ## 存在哪
 *
 * 主进程的加密凭据库（`LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY`），不是 sidecar：
 * 条目里含 API Key，而 sidecar 的 SecretStore 是纯内存实现，重启就丢，
 * 也不该把明文密钥写进 settings.json。
 *
 * 主进程每次向 sidecar 投影模型时读取这份配置，并把本地条目排在服务端目录之前
 * （见 `loadServerV2KnowledgeModelConfig`）。因此：
 * - 未登录 / 服务端没配模型时，本地配置照常可用；
 * - 已登录时，服务端下发的模型补充在后面；
 * - 两者都不需要额外「同步」动作，下一次知识库请求就会生效。
 */
import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, LoaderCircle, PlugZap, Trash2, X } from "lucide-react";

import {
  LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER,
  LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY,
  parseLocalKnowledgeModels,
  type LocalKnowledgeModelEntry,
} from "@zcode/shared";
import {
  TID_SETTINGS_KNOWLEDGE_LOCAL_MODELS_TOGGLE,
  TID_SETTINGS_KNOWLEDGE_MODEL_PROBE,
} from "@zcode/shared/test-ids";

import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { Input } from "@/components/ui/input.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

/** 一条本地模型配置；kind 决定它出现在向量还是重排序区块。 */
type LocalKbModel = LocalKnowledgeModelEntry;

const LOCAL_MODELS_OPEN_STORAGE_KEY = "zcode.settings.knowledge.localModelsOpen.v1";

function readStoredLocalModelsOpen(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(LOCAL_MODELS_OPEN_STORAGE_KEY);
    if (raw === null) return true;
    return raw === "1";
  } catch {
    return true;
  }
}

function persistLocalModelsOpen(open: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_MODELS_OPEN_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // UI 偏好写不进去就退回内存态，不影响配置本身。
  }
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

/** 一次探测的结果；per-kind 各自独立，互不影响。 */
type ProbeState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "ok"; latencyMs: number; detail: string }
  | { status: "fail"; detail: string };

export function KnowledgeLocalModelsSection({
  onSaved,
}: {
  /**
   * 保存成功后回调。
   *
   * 本区块只改凭据库；下面「默认向量模型 / 默认重排序模型」下拉读的是 sidecar
   * 的模型列表，是另一份 state。不通知父组件重拉，就会出现「本地模型保存成功，
   * 但下面的下拉还是显示未配置、点不动」——用户会以为没存进去。
   */
  onSaved?: () => void;
} = {}): React.JSX.Element {
  const { intl } = useZCodeIntl();
  const services = useOptionalServices();
  const platform = useOptionalPlatform();
  const [open, setOpen] = useState(readStoredLocalModelsOpen);
  const onOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    persistLocalModelsOpen(next);
  }, []);
  const [embedding, setEmbedding] = useState<LocalKbModel>(EMPTY_EMBEDDING);
  const [rerank, setRerank] = useState<LocalKbModel>(EMPTY_RERANK);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [probe, setProbe] = useState<Record<"embedding" | "rerank", ProbeState>>({
    embedding: { status: "idle" },
    rerank: { status: "idle" },
  });

  const label = useCallback((id: string) => intl.formatMessage({ id }), [intl]);

  const credentialService = services?.credentialService;

  /** 回填已保存的本地条目（凭据库里就是唯一事实源）。 */
  useEffect(() => {
    let cancelled = false;
    if (!credentialService) return;
    void (async () => {
      try {
        const raw = await credentialService.load(LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY);
        if (cancelled) return;
        const entries = parseLocalKnowledgeModels(raw);
        const emb = entries.find((entry) => entry.kind === "embedding");
        const rrk = entries.find((entry) => entry.kind === "rerank");
        if (emb) setEmbedding(emb);
        if (rrk) setRerank(rrk);
      } catch (loadError) {
        logger.warn("[knowledge-local-models] 读取本地模型配置失败", loadError);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [credentialService]);

  const persist = useCallback(
    async (nextEmbedding: LocalKbModel, nextRerank: LocalKbModel) => {
      if (!credentialService) {
        setError(label("settings.knowledge.modelSaveUnavailable"));
        return;
      }
      setSaving(true);
      setError("");
      setNotice("");
      try {
        const models = [nextEmbedding, nextRerank].filter(isConfigured).map((entry) => ({
          kind: entry.kind,
          name: entry.name.trim(),
          model: entry.model.trim(),
          baseUrl: entry.baseUrl.trim(),
          apiKey: entry.apiKey.trim(),
          ...(entry.dimension ? { dimension: entry.dimension } : {}),
        }));
        // 空数组 = 清除本地配置，主进程投影时自然回落到服务端目录。
        await credentialService.save(
          LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY,
          JSON.stringify({ models }),
        );
        // 换向量模型会让已有索引失效：明确告诉用户下一步要做什么，
        // 避免「保存了但检索结果不对」的困惑。
        setNotice(
          isConfigured(nextEmbedding)
            ? label("settings.knowledge.localModelsSavedRebuild")
            : label("settings.knowledge.localModelsSaved"),
        );
        // 让父组件重拉模型列表，否则下方「默认模型」下拉仍是旧数据。
        onSaved?.();
      } catch (saveError) {
        logger.warn("[knowledge-local-models] 保存失败", saveError);
        setError(saveError instanceof Error ? saveError.message : String(saveError));
      } finally {
        setSaving(false);
      }
    },
    [credentialService, label, onSaved],
  );

  const clear = useCallback(async () => {
    setEmbedding(EMPTY_EMBEDDING);
    setRerank(EMPTY_RERANK);
    await persist(EMPTY_EMBEDDING, EMPTY_RERANK);
  }, [persist]);

  /**
   * 测试连接。
   *
   * 发的是**表单当前值**而不是已保存的配置：用户要先确认端点/密钥/维度对不对，
   * 再决定保不保存。探测在 sidecar 里真实打一次接口，返回延迟与维度校验结果。
   */
  const runProbe = useCallback(
    async (kind: "embedding" | "rerank", entry: LocalKbModel) => {
      const auth = platform?.getLocalKnowledgeGatewayAuth
        ? await platform.getLocalKnowledgeGatewayAuth().catch(() => null)
        : null;
      if (!auth?.url) {
        setProbe((prev) => ({
          ...prev,
          [kind]: { status: "fail", detail: label("settings.knowledge.probeNoEngine") },
        }));
        return;
      }
      setProbe((prev) => ({ ...prev, [kind]: { status: "running" } }));
      try {
        const response = await fetch(`${auth.url}/api/knowledge/owned/models/probe`, {
          method: "POST",
          headers: {
            [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            kind,
            model: entry.model.trim(),
            baseUrl: entry.baseUrl.trim(),
            apiKey: entry.apiKey.trim(),
            ...(kind === "embedding" && entry.dimension ? { dimension: entry.dimension } : {}),
          }),
          signal: AbortSignal.timeout(25_000),
        });
        const payload = (await response.json().catch(() => null)) as {
          ok?: boolean;
          latencyMs?: number;
          detail?: string;
          warning?: string;
          dimension?: number;
          resultCount?: number;
        } | null;
        if (!response.ok || !payload) {
          setProbe((prev) => ({
            ...prev,
            [kind]: { status: "fail", detail: `HTTP ${response.status}` },
          }));
          return;
        }
        if (!payload.ok) {
          setProbe((prev) => ({
            ...prev,
            [kind]: {
              status: "fail",
              detail: payload.detail || label("settings.knowledge.probeFailed"),
            },
          }));
          return;
        }
        const latency = Number(payload.latencyMs) || 0;
        // 维度不一致是检索失效的头号原因，必须显眼提示，不能只说「连接成功」。
        const detail =
          payload.warning ||
          (kind === "embedding" && payload.dimension
            ? `${payload.dimension} 维`
            : `${payload.resultCount ?? 0} 条结果`);
        setProbe((prev) => ({ ...prev, [kind]: { status: "ok", latencyMs: latency, detail } }));
      } catch (probeError) {
        logger.warn("[knowledge-local-models] 测试连接失败", probeError);
        setProbe((prev) => ({
          ...prev,
          [kind]: {
            status: "fail",
            detail: probeError instanceof Error ? probeError.message : String(probeError),
          },
        }));
      }
    },
    [label, platform],
  );

  const renderField = (
    entry: LocalKbModel,
    patch: (next: Partial<LocalKbModel>) => void,
    options: {
      key: string;
      label: string;
      placeholder: string;
      type?: string;
      mono?: boolean;
      className?: string;
    },
  ) => (
    <label className={cn("flex flex-col gap-1.5", options.className)} key={options.key}>
      <span className="text-ui-base font-medium text-foreground-subtle">{options.label}</span>
      <Input
        className={options.mono ? "font-mono" : undefined}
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
        size="lg"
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

  /**
   * 区块标题 + 「测试连接」。
   *
   * 按钮放在标题行右侧而不是表单底部：用户填完端点/密钥就会想立刻验一下，
   * 不该先滚到最下面。结果直接跟在该区块下方，和它测的那个模型绑在一起。
   */
  const renderSectionHeader = (kind: "embedding" | "rerank", entry: LocalKbModel) => {
    const state = probe[kind];
    const canProbe = Boolean(entry.model.trim() && entry.baseUrl.trim());
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-ui-base font-medium text-foreground">
            {label(
              kind === "embedding"
                ? "settings.knowledge.localEmbedding"
                : "settings.knowledge.localRerank",
            )}
          </h4>
          <Button
            data-testid={TID_SETTINGS_KNOWLEDGE_MODEL_PROBE}
            disabled={!canProbe || state.status === "running"}
            onClick={() => void runProbe(kind, entry)}
            size="sm"
            title={canProbe ? undefined : label("settings.knowledge.probeNeedsFields")}
            variant="ghost"
          >
            {state.status === "running" ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
            ) : (
              <PlugZap className="size-3.5" aria-hidden />
            )}
            {state.status === "running"
              ? label("settings.knowledge.probeRunning")
              : label("settings.knowledge.probe")}
          </Button>
        </div>
        {state.status === "ok" ? (
          <p className="flex items-center gap-1.5 text-ui-sm text-success">
            <Check className="size-3.5 shrink-0" aria-hidden />
            {label("settings.knowledge.probeOk")} · {state.latencyMs}ms · {state.detail}
          </p>
        ) : null}
        {state.status === "fail" ? (
          <p className="flex items-start gap-1.5 text-ui-sm text-destructive">
            <X className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{state.detail}</span>
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <div className="border-t border-border">
      <Collapsible onOpenChange={onOpenChange} open={open}>
        <CollapsibleTrigger asChild>
          <button
            className="group flex w-full items-center justify-between gap-4 px-4 py-3 text-left text-ui-base font-medium text-foreground transition-colors hover:bg-surface-hover"
            data-testid={TID_SETTINGS_KNOWLEDGE_LOCAL_MODELS_TOGGLE}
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
            <p className="text-ui-base leading-6 text-foreground-subtle">
              {label("settings.knowledge.localModelsHint")}
            </p>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <section className="space-y-2">
                {renderSectionHeader("embedding", embedding)}
                <div className="grid grid-cols-2 gap-2">
                  {renderField(
                    embedding,
                    (next) => setEmbedding((prev) => ({ ...prev, ...next })),
                    {
                      key: "name",
                      label: label("settings.knowledge.localModelName"),
                      placeholder: "bge-m3",
                    },
                  )}
                  {renderField(
                    embedding,
                    (next) => setEmbedding((prev) => ({ ...prev, ...next })),
                    {
                      key: "model",
                      label: label("settings.knowledge.localModelId"),
                      placeholder: "BAAI/bge-m3",
                    },
                  )}
                  {renderField(
                    embedding,
                    (next) => setEmbedding((prev) => ({ ...prev, ...next })),
                    {
                      key: "baseUrl",
                      label: "Base URL",
                      placeholder: "https://api.example.com/v1",
                    },
                  )}
                  {renderField(
                    embedding,
                    (next) => setEmbedding((prev) => ({ ...prev, ...next })),
                    {
                      key: "apiKey",
                      label: "API Key",
                      placeholder: "sk-...",
                      type: "password",
                    },
                  )}
                  {renderField(
                    embedding,
                    (next) => setEmbedding((prev) => ({ ...prev, ...next })),
                    {
                      key: "dimension",
                      label: label("settings.knowledge.localDimension"),
                      placeholder: "1024",
                      type: "number",
                    },
                  )}
                </div>
              </section>

              <section className="space-y-2">
                {renderSectionHeader("rerank", rerank)}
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
            </div>

            {error ? <p className="text-ui-sm text-destructive">{error}</p> : null}
            {notice ? <p className="text-ui-sm text-success">{notice}</p> : null}

            <div className="flex items-center justify-end gap-2">
              {configured ? (
                <Button disabled={saving} onClick={() => void clear()} size="lg" variant="ghost">
                  <Trash2 className="size-3.5" aria-hidden />
                  {label("settings.knowledge.localModelsClear")}
                </Button>
              ) : null}
              <Button disabled={saving} onClick={() => void persist(embedding, rerank)} size="lg">
                {saving ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null}
                {label("settings.knowledge.localModelsSave")}
              </Button>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
