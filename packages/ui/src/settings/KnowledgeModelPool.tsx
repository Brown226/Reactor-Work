/**
 * 知识库模型池：用 Tab 切换「对话 / 向量 / 重排序」，按供应商分组平铺候选模型。
 *
 * ## 为什么不是三个下拉
 *
 * 原来的三个 `<select>` 只显示模型名，用户看不出这个模型来自哪个供应商、
 * 是不是自己配的本地端点。知识库换向量模型要重建整个索引，选错代价很高，
 * 所以这里改用「供应商 + 模型列表」的形态：一眼看到来源，点一下就换。
 *
 * ## 数据从哪来
 *
 * - 对话模型：sidecar 的 `chatModels`（本地 provider 与 Host 目录合并后的结果）；
 * - 向量 / 重排序：sidecar 的 `models` / `rerankModels`。
 * 供应商名由调用方用 provider 视图补进来（`providerName`），sidecar 不认供应商。
 */
import { useMemo, useState } from "react";
import { Check } from "lucide-react";

import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export type KnowledgeModelKind = "chat" | "embedding" | "rerank";

export interface KnowledgeModelItem {
  /** registry 主键，写回设置时用它。 */
  name: string;
  displayName: string;
  /** 仅 embedding 有。 */
  dimension?: number;
  /** `local` / `server`，用于分组兜底。 */
  source?: string;
  /** 供应商展示名；缺省按来源分组。 */
  providerName?: string;
  /** 调用该模型要用的真实 model id（provider 条目才有）。 */
  model?: string;
  /** provider 条目的端点与密钥：选中时随 modelSpec 一起写给 sidecar。 */
  baseUrl?: string;
  apiKey?: string;
}

const TABS: Array<{ kind: KnowledgeModelKind; labelId: string }> = [
  { kind: "chat", labelId: "settings.knowledge.tabChat" },
  { kind: "embedding", labelId: "settings.knowledge.tabEmbedding" },
  { kind: "rerank", labelId: "settings.knowledge.tabRerank" },
];

const FALLBACK_GROUP: Record<string, string> = {
  local: "本地模型",
  server: "服务端下发",
};

interface KnowledgeModelPoolProps {
  chat: KnowledgeModelItem[];
  embedding: KnowledgeModelItem[];
  rerank: KnowledgeModelItem[];
  value: { chat: string; embedding: string; rerank: string };
  onChange: (kind: KnowledgeModelKind, name: string) => void;
  saving: boolean;
  error?: string;
}

export function KnowledgeModelPool({
  chat,
  embedding,
  rerank,
  value,
  onChange,
  saving,
  error,
}: KnowledgeModelPoolProps): React.JSX.Element {
  const { intl } = useZCodeIntl();
  const [tab, setTab] = useState<KnowledgeModelKind>("chat");
  const label = (id: string) => intl.formatMessage({ id });

  const list = tab === "chat" ? chat : tab === "embedding" ? embedding : rerank;
  const selected = value[tab];

  const groups = useMemo(() => {
    const map = new Map<string, KnowledgeModelItem[]>();
    for (const item of list) {
      const key = item.providerName?.trim() || FALLBACK_GROUP[item.source || ""] || "其他";
      const bucket = map.get(key);
      if (bucket) bucket.push(item);
      else map.set(key, [item]);
    }
    return [...map.entries()];
  }, [list]);

  const hint =
    tab === "chat"
      ? label("settings.knowledge.poolChatHint")
      : tab === "embedding"
        ? label("settings.knowledge.poolEmbeddingHint")
        : label("settings.knowledge.poolRerankHint");

  return (
    <div className="border-t border-border">
      <div className="flex shrink-0 items-center gap-1 px-4 pt-3">
        {TABS.map((item) => (
          <button
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-ui-sm transition-colors",
              tab === item.kind
                ? "border-foreground text-foreground"
                : "border-transparent text-foreground-subtle hover:text-foreground",
            )}
            key={item.kind}
            onClick={() => setTab(item.kind)}
            type="button"
          >
            {label(item.labelId)}
          </button>
        ))}
      </div>

      <div className="px-4 pt-3 text-ui-sm text-foreground-subtle">{hint}</div>

      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="rounded-lg border border-border">
          <button
            className={cn(
              "flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-ui-sm transition-colors hover:bg-surface-hover",
              selected === "" && "bg-surface-hover",
            )}
            disabled={saving}
            onClick={() => onChange(tab, "")}
            type="button"
          >
            <span className="min-w-0 truncate text-foreground">
              {label("settings.knowledge.poolAuto")}
            </span>
            {selected === "" ? (
              <Check className="size-4 shrink-0 text-foreground" aria-hidden />
            ) : null}
          </button>
        </div>

        {groups.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-ui-sm text-foreground-subtle">
            {label("settings.knowledge.poolEmpty")}
          </p>
        ) : null}

        {groups.map(([groupName, items]) => (
          <div className="overflow-hidden rounded-lg border border-border" key={groupName}>
            <div className="flex items-center gap-2 border-b border-border bg-surface-sunken px-3 py-2">
              <span className="min-w-0 truncate text-ui-sm font-medium text-foreground">
                {groupName}
              </span>
              <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                {items.length} 个
              </span>
            </div>
            <div className="flex flex-col">
              {items.map((item) => {
                const active = selected === item.name;
                return (
                  <button
                    className={cn(
                      "flex w-full items-center justify-between gap-3 border-t border-border/60 px-3 py-2.5 text-left text-ui-sm transition-colors first:border-t-0 hover:bg-surface-hover",
                      active && "bg-surface-hover",
                    )}
                    disabled={saving}
                    key={item.name}
                    onClick={() => onChange(tab, item.name)}
                    type="button"
                  >
                    <span className="min-w-0 truncate text-foreground">{item.displayName}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      {item.dimension ? (
                        <span className="text-ui-xs text-foreground-subtle">
                          {item.dimension} 维
                        </span>
                      ) : null}
                      {active ? (
                        <Check className="size-4 text-foreground" aria-hidden />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}

        {error ? <p className="text-ui-xs text-destructive">{error}</p> : null}
      </div>
    </div>
  );
}
