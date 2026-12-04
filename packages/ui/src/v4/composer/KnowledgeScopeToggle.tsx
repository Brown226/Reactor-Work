/**
 * 输入框下方的知识库开关 + 范围选择。
 *
 * ## 为什么需要它
 *
 * 后端早已支持会话级知识库范围：`knowledgeKbIds` 从 createSession / resume / send
 * 一路透传到工具执行上下文（`ToolExecutionContext.knowledgeScope`），
 * `undefined` 回退全局 Agent 范围、`[]` 明确禁止、非空只允许这些库。
 * 但 renderer 侧一直没有任何入口，用户只能在设置页配一次全局范围，
 * 没法按这一次对话临时收窄。
 *
 * ## 交互
 *
 * - 开关关闭 → 本次会话 `knowledgeKbIds = []`，Agent 不检索任何库。
 * - 开关打开 → 默认不限制（跟随全局）；展开面板可勾选具体库收窄范围。
 * - 勾选的库为 0 个时按「不限制」处理，避免用户以为关了却还在检索。
 *
 * 状态由 composer 的草稿配置持有（`SessionConfigState` 之外的会话级字段），
 * 组件本身只渲染与回调，不自己存真相。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpenIcon, CheckIcon, ChevronDownIcon } from "lucide-react";

import { LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER } from "@zcode/shared";

import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { logger } from "@/logger.js";

interface KnowledgeBaseOption {
  id: string;
  name: string;
}

export interface KnowledgeScopeToggleProps {
  /** 是否启用知识库检索。 */
  enabled: boolean;
  /** 已选库 ID；空数组表示不限制（跟随全局 Agent 范围）。 */
  selectedIds: readonly string[];
  onChange: (next: { enabled: boolean; selectedIds: string[] }) => void;
  disabled?: boolean;
  className?: string;
}

export function KnowledgeScopeToggle({
  enabled,
  selectedIds,
  onChange,
  disabled = false,
  className,
}: KnowledgeScopeToggleProps) {
  const platform = useOptionalPlatform();
  const [bases, setBases] = useState<KnowledgeBaseOption[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  /**
   * 面板用 Portal 渲染到 body（2026-12-04）。
   *
   * composer 底部工具条外层有 overflow:hidden，absolute 定位的面板会被裁掉——
   * 实测只能看到提示行、列表被输入框遮住。改用 createPortal + 锚点坐标，
   * 与引用浮层（KnowledgeCitationLink）同一套做法。
   */
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);

  const updateAnchor = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const PANEL_W = 256;
    const GAP = 8;
    const margin = 8;
    // 优先向上弹（工具条在屏幕底部），空间不够再向下。
    const above = rect.top;
    const top = above > 280 ? rect.top - GAP - 280 : rect.bottom + GAP;
    const left = Math.min(
      Math.max(margin, rect.left),
      Math.max(margin, window.innerWidth - PANEL_W - margin),
    );
    setAnchor({ top, left });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    updateAnchor();
    window.addEventListener("resize", updateAnchor);
    window.addEventListener("scroll", updateAnchor, true);
    return () => {
      window.removeEventListener("resize", updateAnchor);
      window.removeEventListener("scroll", updateAnchor, true);
    };
  }, [open, updateAnchor]);

  // 库列表只在首次展开时拉一次：收起状态下不产生任何网络请求。
  useEffect(() => {
    if (!open || bases.length > 0) return;
    const getAuth = platform?.getLocalKnowledgeGatewayAuth;
    if (!getAuth) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const auth = await getAuth();
        if (!auth?.url) return;
        const response = await fetch(`${auth.url}/api/knowledge/owned/bases`, {
          headers: { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token },
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = (await response.json()) as { bases?: Array<Record<string, unknown>> };
        if (cancelled) return;
        setBases(
          (payload.bases ?? []).map((base) => ({
            id: String(base["id"] ?? ""),
            name: String(base["name"] ?? "未命名知识库"),
          })).filter((base) => base.id),
        );
      } catch (error) {
        logger.warn("[knowledge-scope] 读取知识库列表失败", error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bases.length, open, platform]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const scopeLabel = !enabled
    ? "未启用"
    : selectedIds.length === 0
      ? "全部知识库"
      : `${selectedIds.length} 个库`;

  const toggleBase = (id: string) => {
    const next = new Set(selectedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange({ enabled: true, selectedIds: [...next] });
  };

  return (
    <div className={cn("relative", className)} ref={anchorRef}>
      {/*
        视觉对齐「电脑控制」入口（V4ComposerCuaEntry）：同为 composer 左下常驻按钮，
        用 ghost Button + 图标 + 文字，而不是自绘胶囊——同一行里两种形态会显得杂。
        点主按钮切换开关；开启后右侧出现下拉箭头，用来勾选具体库。
      */}
      <div className="flex items-center">
        <Button
          aria-label={enabled ? "知识库检索已开启" : "知识库检索未开启"}
          aria-pressed={enabled}
          className="group/kb h-7 w-fit justify-center gap-1 rounded-lg px-1.5 py-1.5 text-ui-base data-[composer-compact=true]:size-7 data-[composer-compact=true]:gap-0 data-[composer-compact=true]:p-0"
          data-kb-state={enabled ? "on" : "off"}
          disabled={disabled}
          onClick={() => onChange({ enabled: !enabled, selectedIds: [...selectedIds] })}
          size="default"
          title={enabled ? "本次对话会检索知识库" : "本次对话不检索知识库"}
          type="button"
          variant="ghost"
        >
          <BookOpenIcon
            className={cn("size-4 shrink-0", enabled ? "text-accent" : "")}
            aria-hidden
          />
          <span className="inline-flex whitespace-nowrap group-data-[composer-compact=true]/kb:hidden">
            知识库
          </span>
          <span
            className={cn(
              "whitespace-nowrap text-[10px] group-data-[composer-compact=true]/kb:hidden",
              enabled ? "text-foreground-subtle" : "text-foreground-subtlest",
            )}
          >
            {scopeLabel}
          </span>
        </Button>
        {enabled ? (
          <button
            aria-expanded={open}
            aria-label="选择知识库范围"
            className="rounded-md p-1 text-foreground-subtle transition-colors hover:bg-surface-hover hover:text-foreground"
            onClick={() => setOpen((prev) => !prev)}
            title="选择知识库范围"
            type="button"
          >
            <ChevronDownIcon
              className={cn("size-3.5 transition-transform", open && "rotate-180")}
              aria-hidden
            />
          </button>
        ) : null}
      </div>

      {open && enabled && anchor
        ? createPortal(
        <div
          className="fixed z-[100] w-64 overflow-hidden rounded-lg border border-border bg-popover text-foreground shadow-xl"
          style={{ top: anchor.top, left: anchor.left }}
          role="dialog"
          aria-label="知识库范围"
        >
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <span className="text-ui-xs font-medium">检索范围</span>
            <button
              className="text-ui-xs text-foreground-subtle hover:text-foreground"
              onClick={() => onChange({ enabled: true, selectedIds: [] })}
              type="button"
            >
              全部
            </button>
          </div>
          <div className="max-h-56 overflow-auto p-1">
            {loading ? (
              <p className="px-3 py-4 text-ui-xs text-foreground-subtle">正在加载…</p>
            ) : bases.length === 0 ? (
              <p className="px-3 py-4 text-ui-xs text-foreground-subtle">还没有知识库</p>
            ) : (
              bases.map((base) => {
                const checked = selectedSet.has(base.id);
                return (
                  <button
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm transition-colors hover:bg-surface-hover"
                    key={base.id}
                    onClick={() => toggleBase(base.id)}
                    type="button"
                  >
                    <span
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded border",
                        checked
                          ? "border-accent bg-accent text-accent-foreground"
                          : "border-border",
                      )}
                    >
                      {checked ? <CheckIcon className="size-3" aria-hidden /> : null}
                    </span>
                    <span className="truncate">{base.name}</span>
                  </button>
                );
              })
            )}
          </div>
          <p className="border-t border-border px-3 py-2 text-[11px] leading-relaxed text-foreground-subtle">
            不勾选任何库时检索全部；勾选后只在这些库里查。
          </p>
        </div>,
            document.body,
          )
        : null}
    </div>
  );
}
