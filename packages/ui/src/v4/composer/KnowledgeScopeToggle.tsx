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
import { BookOpenIcon, ChevronDownIcon } from "lucide-react";

import { LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER } from "@zcode/shared";

import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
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
  /**
   * 锚点用 `bottom` 而不是 `top`。
   *
   * 之前按「面板高 280px」倒推 top，但面板实际高度随库数量变化（2 个库时只有 ~130px），
   * 于是向上弹时被推到按钮上方 280px 处——直接飞到页面中部。
   * 改用 bottom 定位：把面板**底边**固定在按钮上沿，高度由内容自己决定。
   */
  const [anchor, setAnchor] = useState<{ bottom: number; left: number } | null>(null);

  const updateAnchor = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const PANEL_W = 256;
    const GAP = 8;
    const margin = 8;
    const left = Math.min(
      Math.max(margin, rect.left),
      Math.max(margin, window.innerWidth - PANEL_W - margin),
    );
    // 工具条贴近屏幕底部，正常情况一律向上弹；只有上方确实放不下
    // （窗口很矮 / 工具条在顶部）才改为贴着可视区顶端。
    const spaceAbove = rect.top - GAP - margin;
    const bottom = spaceAbove >= 120 ? window.innerHeight - rect.top + GAP : window.innerHeight - margin;
    setAnchor({ bottom, left });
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

  /**
   * 浮层关闭（2026-12-06）：面板是 createPortal 到 body，脱离 composer 子树。
   * 之前只靠「再点一次箭头」关闭，于是展开面板后切到设置页 / 侧栏，面板仍浮在上面，
   * 与设置内容重叠（实测在「设置 → 知识库」页可见）。
   * 三条退路：Escape、点面板外、composer 卸载；与引用浮层保持同一套交互。
   */
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  /**
   * 切到设置页时强制收起（2026-12-06）。
   *
   * 工作区在设置页打开时并未卸载：`RootWorkspaceContent` 只给壳层加 opacity-0 +
   * `data-root-workspace-surface="inert"`，子树仍挂载。所以卸载清理不会触发，
   * portal 到 body 的面板会继续压在设置页上（实测在「设置 → 知识库」重叠）。
   * 这里监听根节点已有的 `data-reactor-settings-open` 标记，出现即收起。
   */
  useEffect(() => {
    if (!open) return undefined;
    const html = document.documentElement;
    const sync = () => {
      if (html.hasAttribute("data-reactor-settings-open")) setOpen(false);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(html, { attributes: true, attributeFilter: ["data-reactor-settings-open"] });
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => () => setOpen(false), []);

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
            className={cn("size-4 shrink-0", enabled ? "text-primary" : "")}
            aria-hidden
          />
          <span className="inline-flex whitespace-nowrap group-data-[composer-compact=true]/kb:hidden">
            知识库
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
        <>
          {/* 透明遮罩：只负责「点外面关闭」，不压暗页面，与引用浮层一致。 */}
          <div
            className="fixed inset-0 z-[99]"
            onMouseDown={(event) => {
              event.preventDefault();
              setOpen(false);
            }}
            role="presentation"
          />
          <div
            className="fixed z-[100] w-64 overflow-hidden rounded-lg border border-border bg-popover text-foreground shadow-xl"
            style={{ bottom: anchor.bottom, left: anchor.left }}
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
                    {/* 复用系统 Checkbox：选中态是品牌蓝底白勾，与设置页一致。
                        自绘 span 在 Tailwind JIT 下 bg-primary 不生效（实测白底），
                        改用组件本身的 data-state 变体，样式由已编译的规则提供。 */}
                    <Checkbox
                      checked={checked}
                      className="pointer-events-none"
                      tabIndex={-1}
                    />
                    <span className="truncate">{base.name}</span>
                  </button>
                );
              })
            )}
          </div>
          </div>
        </>,
            document.body,
          )
        : null}
    </div>
  );
}
