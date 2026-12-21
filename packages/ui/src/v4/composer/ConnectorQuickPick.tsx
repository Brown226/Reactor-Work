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
 * ## 为什么只列已安装的
 *
 * 这个入口回答的是「本次对话用哪个软件干活」，没装的软件点了也干不了，列出来只是
 * 噪音；未安装的完整目录仍在市场页「连接器」里可查（那里如实标注安装状态）。
 * 因此过滤条件是「本机已安装 + 有技能包」——两者缺一都是死入口。
 *
 * 本机一个可用的都没有时整块不渲染。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckIcon, ChevronDownIcon, PlugIcon, XIcon } from "lucide-react";
import { stageAtLeast, type EngineeringCapability } from "@zcode/shared";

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
  const refresh = platform?.engineering?.refresh;

  // 首次挂载探一次；之后只在窗口重新聚焦时补一次（节流 30 秒）。
  // 诊断要查 COM 注册表与进程，代价不低，不能每次展开都跑。
  // 刷新目录放在诊断之前：管理台刚停用的连接器不能继续出现在输入框的快捷入口里。
  useEffect(() => {
    // 连接器入口只在 ≥2.1 开放；低版本不探测本机工程软件，避免多余开销。
    if (!diagnose || !stageAtLeast("2.1")) return;
    let cancelled = false;
    let lastRunAt = 0;
    const load = async () => {
      lastRunAt = Date.now();
      if (refresh) await refresh().catch(() => undefined);
      const report = await diagnose();
      if (cancelled) return;
      // 只列本机已安装且有技能包的条目：未安装的点不了，没有 skillDir 的插不进
      // `$技能名`，两者都是死入口。未安装的完整目录在市场页「连接器」。
      setCapabilities(
        (report.capabilities ?? []).filter((item) => item.installed && item.skillDir?.trim()),
      );
    };
    void load().catch((error: unknown) => {
      logger.warn("[connector-quick-pick] 读取工程软件清单失败", error);
    });
    const onFocus = () => {
      if (Date.now() - lastRunAt < 30_000) return;
      void load().catch((error: unknown) => {
        logger.warn("[connector-quick-pick] 刷新工程软件清单失败", error);
      });
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [diagnose, refresh]);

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

  // 未选中或一个都没装：整块不渲染。入口只在「+」菜单里，选中后输入框旁才出现该连接器的
  // 图标；此前未选中也常驻一个「连接器」按钮，发送后仍留着选中态，等于没有取消路径。
  if (!stageAtLeast("2.1") || capabilities.length === 0 || !selected) return null;

  const pick = (capability: EngineeringCapability) => {
    setOpen(false);
    // 再点一次已选中的条目就是取消选择；否则选完只能靠「清除」，加号菜单里更是退不回去。
    if (capability.server === selectedServer) {
      onClear();
      return;
    }
    const prompt = capability.starters?.[0] ?? capability.hint ?? "";
    onSelect(capability, prompt);
  };

  return (
    <div className={cn("relative", className)} ref={anchorRef}>
      <div className="relative flex items-center">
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
        {selected ? (
          <button
            type="button"
            aria-label="关闭当前连接器"
            className="absolute left-3 top-0.5 z-10 flex size-3.5 items-center justify-center rounded-full bg-surface text-foreground-subtle shadow-sm ring-1 ring-border transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:opacity-50"
            disabled={disabled}
            onClick={onClear}
            title="关闭当前连接器"
          >
            <XIcon aria-hidden className="size-2.5" />
          </button>
        ) : null}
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
