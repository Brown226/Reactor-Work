/**
 * 输入框旁的工程连接器入口。
 *
 * ## 为什么需要它
 *
 * 连接器能力此前只在市场页「连接器」标签里可见：用户要先离开对话、翻到市场、
 * 找到卡片、点开详情、再点「在对话里使用」。真正干活的时候没有人会走这条路。
 *
 * 这个组件把入口放到输入框旁边：点一下选软件，选中后自动把 `$技能名` 插进草稿，
 * 并记住「本次对话用哪个软件」，再次点击可以换一个。
 *
 * ## 与知识库开关的区别
 *
 * 知识库开关改的是会话配置（`knowledgeKbIds`，随 createSession 下发）；连接器
 * 不是会话配置——它是 Agent 运行时按需调 `connect_engineering_software` 才连的。
 * 所以这里**只做两件事**：把 `$技能名` 预填进草稿（告诉 Agent 该用哪套技能），
 * 以及展示当前选择。不写任何会话配置，也不需要后端配合。
 *
 * ## 为什么未安装的也列出来
 *
 * 服务端下发的是「这家企业能用哪些软件」，不是「这台机器装了什么」。只列已安装
 * 会让没装 CAD 的机器整个入口消失，用户根本不知道有这能力。未安装的照常可点：
 * 预填 `$技能名` 后若软件确实不在，Agent 会在对话里说明原因——这正是产品口径
 * （不为「连不上」另做界面）。只在条目上标一句「未安装」作为提示。
 *
 * 只有服务端一个连接器都不下发时才整块不渲染。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckIcon, ChevronDownIcon, PlugIcon } from "lucide-react";
import type { EngineeringCapability } from "@zcode/shared";

import { Button } from "@/components/ui/button.js";
import { ConnectorIcon } from "@/components/connectorIcons.js";
import { cn } from "@/components/lib/utils.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { logger } from "@/logger.js";

export interface ConnectorQuickPickProps {
  /** 当前选中的连接器 server；null 表示未选。 */
  selectedServer: string | null;
  /** 选中某个连接器。prompt 为示例句，供调用方预填草稿。 */
  onSelect: (capability: EngineeringCapability, prompt: string) => void;
  /** 清空选择（从草稿里移除 mention）。 */
  onClear: () => void;
  disabled?: boolean;
  className?: string;
}

export function ConnectorQuickPick({
  selectedServer,
  onSelect,
  onClear,
  disabled = false,
  className,
}: ConnectorQuickPickProps) {
  const platform = useOptionalPlatform();
  const [capabilities, setCapabilities] = useState<EngineeringCapability[]>([]);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ bottom: number; left: number } | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);

  const diagnose = platform?.engineering?.diagnose;

  // 只在首次挂载时探一次：诊断要查 COM 注册表与进程，代价不低，不能每次展开都跑。
  useEffect(() => {
    if (!diagnose) return;
    let cancelled = false;
    void diagnose()
      .then((report) => {
        if (cancelled) return;
        // 服务端下发的全部列出（含未安装）；没有 skillDir 的条目点了也插不进
        // `$技能名`，属于死入口，直接过滤掉。
        setCapabilities((report.capabilities ?? []).filter((item) => item.skillDir?.trim()));
      })
      .catch((error: unknown) => {
        logger.warn("[connector-quick-pick] 读取工程软件清单失败", error);
      });
    return () => {
      cancelled = true;
    };
  }, [diagnose]);

  const selected = useMemo(
    () => capabilities.find((item) => item.server === selectedServer) ?? null,
    [capabilities, selectedServer],
  );

  const updateAnchor = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const PANEL_W = 288;
    const GAP = 8;
    const margin = 8;
    const left = Math.min(
      Math.max(margin, rect.left),
      Math.max(margin, window.innerWidth - PANEL_W - margin),
    );
    const spaceAbove = rect.top - GAP - margin;
    const bottom =
      spaceAbove >= 160 ? window.innerHeight - rect.top + GAP : window.innerHeight - margin;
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

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  // 切到设置页时收起：面板是 portal 到 body 的，工作区在设置页只是 inert 不卸载，
  // 不主动收会压住设置内容（与知识库开关同一处理）。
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

  // 一个都没装：整块不渲染，不给死入口。
  if (capabilities.length === 0) return null;

  const pick = (capability: EngineeringCapability) => {
    const prompt = capability.starters?.[0] ?? capability.hint ?? "";
    onSelect(capability, prompt);
    setOpen(false);
  };

  return (
    <div className={cn("relative", className)} ref={anchorRef}>
      <div className="flex items-center">
        <Button
          aria-label={selected ? `当前连接器：${selected.productName}` : "选择工程连接器"}
          aria-pressed={Boolean(selected)}
          className="group/cp h-7 w-fit justify-center gap-1 rounded-lg px-1.5 py-1.5 text-ui-base data-[composer-compact=true]:size-7 data-[composer-compact=true]:gap-0 data-[composer-compact=true]:p-0"
          data-connector-state={selected ? "on" : "off"}
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
          size="default"
          title={selected ? `本次对话使用 ${selected.productName}` : "选择工程软件"}
          type="button"
          variant="ghost"
        >
          {selected ? (
            <ConnectorIcon server={selected.server} productName={selected.productName} size={16} />
          ) : (
            <PlugIcon className="size-4 shrink-0" aria-hidden />
          )}
          <span className="inline-flex max-w-24 truncate whitespace-nowrap group-data-[composer-compact=true]/cp:hidden">
            {selected ? selected.productName : "连接器"}
          </span>
          <ChevronDownIcon
            className={cn("size-3 shrink-0 transition-transform", open && "rotate-180")}
            aria-hidden
          />
        </Button>
      </div>

      {open && anchor
        ? createPortal(
            <>
              <div
                className="fixed inset-0 z-[99]"
                onMouseDown={(event) => {
                  event.preventDefault();
                  setOpen(false);
                }}
                role="presentation"
              />
              <div
                className="fixed z-[100] w-72 overflow-hidden rounded-lg border border-border bg-popover text-foreground shadow-xl"
                style={{ bottom: anchor.bottom, left: anchor.left }}
                role="dialog"
                aria-label="选择工程软件"
              >
                <div className="flex items-center justify-between border-b border-border px-3 py-2">
                  <span className="text-ui-xs font-medium">工程软件</span>
                  {selected ? (
                    <button
                      className="text-ui-xs text-foreground-subtle hover:text-foreground"
                      onClick={() => {
                        onClear();
                        setOpen(false);
                      }}
                      type="button"
                    >
                      清除
                    </button>
                  ) : null}
                </div>
                <div className="max-h-64 overflow-auto p-1">
                  {capabilities.map((capability) => {
                    const active = capability.server === selectedServer;
                    return (
                      <button
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm transition-colors hover:bg-surface-hover"
                        key={capability.server}
                        onClick={() => pick(capability)}
                        type="button"
                      >
                        <ConnectorIcon
                          server={capability.server}
                          productName={capability.productName}
                          size={16}
                        />
                        <span className="min-w-0 flex-1 truncate">{capability.productName}</span>
                        {active ? (
                          <CheckIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>,
            document.body,
          )
        : null}
    </div>
  );
}
