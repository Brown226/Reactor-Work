/* oxlint-disable eslint(max-lines) -- 提示面板集中承载虚拟列表和 E2E 定位属性，暂不为少量测试属性拆组件。 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  TID_PROMPT_SUGGESTION_OPTION,
  TID_PROMPT_SUGGESTION_PANEL,
  TID_PROMPT_SUGGESTION_SECTION,
  TID_PROMPT_SUGGESTION_STATUS,
  testId,
} from "@zcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { CircleAlertIcon, Info } from "lucide-react";
import {
  EMPTY_SCROLL_MASK_STATE,
  getVerticalScrollMaskStyle,
  resolveVerticalScrollMaskState,
  type ScrollMaskState,
} from "@/mentions/components/scrollMask.js";

export interface MentionPanelOption {
  id: string;
  label: string;
  description: string;
  content?: ReactNode;
  meta?: ReactNode;
  /** 禁选态（如同名 Plugin 冲突 fail closed）：可见但不可点击，键盘导航由上层跳过。 */
  disabled?: boolean;
  /** 禁选原因；无自定义 content 时展示在描述位。 */
  disabledReason?: string;
}

export interface MentionPanelSection {
  id: string;
  title: string;
  options: MentionPanelOption[];
  emptyText: string;
  loadingText?: string;
  loading?: boolean;
  errorText?: string | null;
  /** 组内一行弱提示（插件分组的失败状态），不用错误行的红底。 */
  noticeText?: string | null;
  /** 项目名称在单组搜索结果中也需要可见。 */
  showHeader?: boolean;
  /** 在分组上方画一条分隔线（多段无标题清单用它分段）。 */
  dividerBefore?: boolean;
}

interface MentionPanelProps {
  title: string;
  description: string;
  /** 列表上方的固定区域（「+」菜单子面板的搜索框）；不参与虚拟滚动。 */
  header?: ReactNode;
  footer?: ReactNode;
  listMaxHeight?: string;
  trigger: string;
  sections: MentionPanelSection[];
  emptyText: string;
  selectedIndex: number;
  /** 当前触发符与查询；变化时即使选中项不变也重新定位（重新输入关键字回到开头）。 */
  selectionScope?: string | null;
  hasActiveQuery: boolean;
  onSelect: (index: number) => void;
  /** 悬停候选行（或离开列表）时上报 option id，供「+」菜单切换右侧分组子面板。 */
  onHoverOption?: (optionId: string | null) => void;
}

type VirtualRow =
  | {
      kind: "divider";
      sectionId: string;
    }
  | {
      kind: "section_header";
      sectionId: string;
      title: string;
    }
  | {
      kind: "status";
      sectionId: string;
      content: "loading" | "error" | "notice" | "empty";
      text: string;
    }
  | {
      kind: "option";
      sectionId: string;
      option: MentionPanelOption;
      flatOptionIndex: number;
    };

const OPTION_ROW_HEIGHT = 34;
const STATUS_ROW_HEIGHT = 40;
const DIVIDER_ROW_HEIGHT = 9;
const LOADING_ROW_COUNT = 4;
export const SECTION_HEADER_ROW_HEIGHT = 34;

// 分组标题改用 base 字号后，旧的 28px 虚拟行装不下默认行高与 12px 上下 padding。
// 使用与命令项一致的 32px 可见高度和 34px 虚拟行高度，避免裁切或覆盖下一行。
export const SECTION_HEADER_CLASS_NAME =
  "flex h-8 items-center px-3 text-ui-base font-semibold uppercase tracking-wide text-foreground-subtle";

export function buildVirtualRows(sections: MentionPanelSection[]): VirtualRow[] {
  const rows: VirtualRow[] = [];
  let flatOptionIndex = 0;
  const shouldRenderSectionHeader = sections.length > 1;

  for (const section of sections) {
    // 分隔线只在非首段渲染：空清单或首段没有前置内容时不画多余的线。
    if (section.dividerBefore && rows.length > 0) {
      rows.push({ kind: "divider", sectionId: section.id });
    }

    if ((shouldRenderSectionHeader || section.showHeader) && section.title.trim().length > 0) {
      rows.push({
        kind: "section_header",
        sectionId: section.id,
        title: section.title,
      });
    }

    if (section.errorText) {
      rows.push({
        kind: "status",
        sectionId: section.id,
        content: "error",
        text: section.errorText,
      });
    } else if (section.noticeText) {
      rows.push({
        kind: "status",
        sectionId: section.id,
        content: "notice",
        text: section.noticeText,
      });
    } else if (section.loading) {
      rows.push({
        kind: "status",
        sectionId: section.id,
        content: "loading",
        text: section.loadingText ?? section.emptyText,
      });
    } else if (section.options.length === 0) {
      rows.push({
        kind: "status",
        sectionId: section.id,
        content: "empty",
        text: section.emptyText,
      });
    } else {
      for (const option of section.options) {
        rows.push({
          kind: "option",
          sectionId: section.id,
          option,
          flatOptionIndex,
        });
        flatOptionIndex += 1;
      }
    }
  }

  return rows;
}

export function MentionPanel({
  title,
  description,
  header,
  footer,
  listMaxHeight,
  sections,
  emptyText,
  selectedIndex,
  selectionScope,
  hasActiveQuery,
  onSelect,
  onHoverOption,
  trigger,
}: MentionPanelProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [hoveredOptionIndex, setHoveredOptionIndex] = useState<number | null>(null);
  const [scrollMaskState, setScrollMaskState] = useState<ScrollMaskState>(EMPTY_SCROLL_MASK_STATE);

  const virtualRows = useMemo(() => buildVirtualRows(sections), [sections]);

  // 悬停上报按 option id 而不是扁平序号：上层用它识别「悬停的是哪个分组行」。
  const handleHover = useCallback(
    (index: number | null) => {
      setHoveredOptionIndex(index);
      if (!onHoverOption) return;
      const hovered =
        index === null
          ? null
          : virtualRows.find((row) => row.kind === "option" && row.flatOptionIndex === index);
      onHoverOption(hovered?.kind === "option" ? hovered.option.id : null);
    },
    [onHoverOption, virtualRows],
  );

  // 加载占位与结果行高度不同；同数量切换时也必须让虚拟列表重新计算布局。
  const getItemKey = useCallback(
    (index: number) => {
      const row = virtualRows[index];
      if (!row) return index;
      if (row.kind === "option") return JSON.stringify([row.sectionId, row.kind, row.option.id]);
      return JSON.stringify([row.sectionId, row.kind, row.kind === "status" ? row.content : ""]);
    },
    [virtualRows],
  );

  const virtualizer = useVirtualizer({
    getItemKey,
    count: virtualRows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => {
      const row = virtualRows[index];
      if (row?.kind === "option") return OPTION_ROW_HEIGHT;
      if (row?.kind === "divider") return DIVIDER_ROW_HEIGHT;
      if (row?.kind === "section_header") return SECTION_HEADER_ROW_HEIGHT;
      if (row?.kind === "status" && row.content === "loading") {
        return OPTION_ROW_HEIGHT * LOADING_ROW_COUNT;
      }
      return STATUS_ROW_HEIGHT;
    },
    overscan: 8,
  });
  const totalVirtualSize = virtualizer.getTotalSize();

  const updateScrollMaskState = useCallback(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) {
      setScrollMaskState(EMPTY_SCROLL_MASK_STATE);
      return;
    }

    const nextState = resolveVerticalScrollMaskState({
      clientHeight: scrollContainer.clientHeight,
      scrollHeight: scrollContainer.scrollHeight,
      scrollTop: scrollContainer.scrollTop,
    });

    setScrollMaskState((current) =>
      current.showTop === nextState.showTop && current.showBottom === nextState.showBottom
        ? current
        : nextState,
    );
  }, []);

  const scrollMaskStyle = useMemo(
    () => getVerticalScrollMaskStyle(scrollMaskState),
    [scrollMaskState],
  );

  // Scroll selected option into view
  const selectedVirtualIndex = useMemo(
    () =>
      virtualRows.findIndex(
        (row) => row.kind === "option" && row.flatOptionIndex === selectedIndex,
      ),
    [virtualRows, selectedIndex],
  );

  const selectedOptionKey = selectedVirtualIndex >= 0 ? getItemKey(selectedVirtualIndex) : null;
  const revealedSelectionRef = useRef<string | null>(null);

  useEffect(() => {
    if (selectedVirtualIndex < 0 || selectedOptionKey === null) return;
    // Bug 根因（ZCT-2122356778527907840）：这里曾在每次 virtualRows 换引用时都滚回选中项。
    // 候选刷新（后台任务状态变化触发 state:projects）会重建 virtualRows，而滚轮不改变选中项，
    // 默认选中首项，于是用户滚到中段的列表被拉回开头。
    // 修法：只在“选中项身份”变化时定位，身份 = 查询 + 选中序号 + 该选项的行 key。
    // 键盘移动、换查询、前置分组加载完使首项换人都会改变身份；同一结果的刷新不会。
    const selectionIdentity = JSON.stringify([
      selectionScope ?? null,
      selectedIndex,
      selectedOptionKey,
    ]);
    if (revealedSelectionRef.current === selectionIdentity) return;
    revealedSelectionRef.current = selectionIdentity;
    // 前置分组可能仍在加载，首项不一定在列表顶部；只定位到该选项紧邻的标题。
    if (selectedIndex === 0 && virtualRows[selectedVirtualIndex - 1]?.kind === "section_header") {
      virtualizer.scrollToIndex(selectedVirtualIndex - 1, { align: "start" });
    } else {
      virtualizer.scrollToIndex(selectedVirtualIndex, { align: "auto" });
    }
  }, [
    selectedIndex,
    selectedOptionKey,
    selectedVirtualIndex,
    selectionScope,
    virtualRows,
    virtualizer,
  ]);

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) {
      setScrollMaskState(EMPTY_SCROLL_MASK_STATE);
      return;
    }

    let frameId: number | null = null;
    const scheduleUpdate = () => {
      if (frameId !== null) {
        return;
      }
      frameId = requestAnimationFrame(() => {
        frameId = null;
        updateScrollMaskState();
      });
    };

    updateScrollMaskState();
    scrollContainer.addEventListener("scroll", scheduleUpdate, {
      passive: true,
    });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleUpdate);
      resizeObserver.observe(scrollContainer);
      const contentElement = scrollContainer.firstElementChild;
      if (contentElement) {
        resizeObserver.observe(contentElement);
      }
    } else {
      window.addEventListener("resize", scheduleUpdate);
    }

    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
      scrollContainer.removeEventListener("scroll", scheduleUpdate);
      resizeObserver?.disconnect();
      if (typeof ResizeObserver === "undefined") {
        window.removeEventListener("resize", scheduleUpdate);
      }
    };
  }, [totalVirtualSize, updateScrollMaskState, virtualRows.length]);

  return (
    <div
      className="mb-1 overflow-hidden rounded-2xl border border-border bg-menu shadow-xs"
      data-testid={TID_PROMPT_SUGGESTION_PANEL}
      data-trigger={trigger}
    >
      {header ? <div className="shrink-0">{header}</div> : null}
      {virtualRows.length > 0 ? (
        <div
          ref={scrollContainerRef}
          className="max-h-56 overflow-y-auto px-1 py-0.75 [overflow-anchor:none]"
          role="listbox"
          aria-label={title}
          onMouseLeave={() => handleHover(null)}
          style={{ ...scrollMaskStyle, ...(listMaxHeight ? { maxHeight: listMaxHeight } : {}) }}
        >
          <div
            style={{
              height: `${totalVirtualSize}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const row = virtualRows[virtualItem.index];
              if (!row) return null;

              return (
                <div
                  key={virtualItem.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${virtualItem.size}px`,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  {row.kind === "status" ? (
                    <StatusRow row={row} />
                  ) : row.kind === "divider" ? (
                    <div aria-hidden="true" className="px-3 py-1">
                      <div className="h-px bg-border" />
                    </div>
                  ) : row.kind === "section_header" ? (
                    <SectionHeaderRow row={row} />
                  ) : (
                    <OptionRow
                      row={row}
                      isSelected={row.flatOptionIndex === selectedIndex}
                      isHovered={row.flatOptionIndex === hoveredOptionIndex}
                      onSelect={onSelect}
                      onHover={handleHover}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : hasActiveQuery && emptyText ? (
        <div className="flex items-center justify-between px-4 py-3 text-ui-base text-foreground-subtlest">
          {emptyText}
        </div>
      ) : null}
      {!hasActiveQuery && footer ? footer : null}
      {!hasActiveQuery && description ? (
        <div className="flex items-center gap-2 px-4 py-3 text-ui-base text-foreground-subtle">
          <Info className="size-4 shrink-0 text-foreground" />
          <span>{description}</span>
        </div>
      ) : null}
    </div>
  );
}

function SectionHeaderRow({ row }: { row: Extract<VirtualRow, { kind: "section_header" }> }) {
  return (
    <div
      className={SECTION_HEADER_CLASS_NAME}
      data-testid={testId(TID_PROMPT_SUGGESTION_SECTION, row.sectionId)}
      data-section-id={row.sectionId}
    >
      {row.title}
    </div>
  );
}

function StatusRow({ row }: { row: Extract<VirtualRow, { kind: "status" }> }) {
  if (row.content === "loading") {
    return (
      <div
        role="status"
        aria-label={row.text}
        aria-busy="true"
        data-testid={testId(TID_PROMPT_SUGGESTION_STATUS, row.sectionId)}
        data-section-id={row.sectionId}
        data-status="loading"
      >
        {Array.from({ length: LOADING_ROW_COUNT }, (_, index) => (
          <div key={index} aria-hidden="true" className="py-px">
            <div className="flex h-8 items-center gap-3 px-3 motion-safe:animate-pulse">
              <span className="size-5 shrink-0 rounded-md bg-surface-hover" />
              <span className="h-3 w-28 rounded-sm bg-surface-hover" />
              <span className="hidden h-2.5 w-40 rounded-sm bg-surface-hover sm:block" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (row.content === "error") {
    return (
      <div
        className="rounded-xl bg-destructive px-5 py-2 text-ui-base text-destructive-foreground"
        data-testid={testId(TID_PROMPT_SUGGESTION_STATUS, row.sectionId)}
        data-section-id={row.sectionId}
        data-status="error"
      >
        {row.text}
      </div>
    );
  }

  if (row.content === "notice") {
    return (
      <div
        className="flex items-center gap-2 rounded-xl px-5 py-2 text-ui-sm text-foreground-subtle"
        data-testid={testId(TID_PROMPT_SUGGESTION_STATUS, row.sectionId)}
        data-section-id={row.sectionId}
        data-status="notice"
      >
        <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{row.text}</span>
      </div>
    );
  }

  return (
    <div
      className="rounded-xl px-5 py-2 text-ui-base text-foreground-subtlest"
      data-testid={testId(TID_PROMPT_SUGGESTION_STATUS, row.sectionId)}
      data-section-id={row.sectionId}
      data-status="empty"
    >
      {row.text}
    </div>
  );
}

function OptionRow({
  row,
  isSelected,
  isHovered,
  onSelect,
  onHover,
}: {
  row: Extract<VirtualRow, { kind: "option" }>;
  isSelected: boolean;
  isHovered: boolean;
  onSelect: (index: number) => void;
  onHover: (index: number | null) => void;
}) {
  const { option, flatOptionIndex } = row;
  const isDisabled = option.disabled === true;

  return (
    <div className="py-px w-full">
      <button
        type="button"
        role="option"
        aria-selected={isSelected}
        aria-disabled={isDisabled}
        disabled={isDisabled}
        data-testid={testId(TID_PROMPT_SUGGESTION_OPTION, option.id)}
        data-section-id={row.sectionId}
        data-option-id={option.id}
        data-option-index={flatOptionIndex}
        data-selected={isSelected ? "true" : "false"}
        data-disabled={isDisabled ? "true" : "false"}
        className={cn(
          "flex h-8 w-full items-center gap-3 rounded-xl px-3 text-left transition-colors",
          isDisabled
            ? "cursor-not-allowed opacity-50"
            : isSelected
              ? "bg-selected"
              : isHovered
                ? "bg-hover"
                : "hover:bg-hover",
        )}
        onMouseDown={(event) => {
          event.preventDefault();
          // 禁选项不触发选择：fail closed，冲突 Plugin 不能被插入。
          if (isDisabled) {
            return;
          }
          onSelect(flatOptionIndex);
        }}
        onMouseEnter={() => onHover(isDisabled ? null : flatOptionIndex)}
      >
        {option.content ? (
          <>{option.content}</>
        ) : (
          <span className="min-w-0 flex-1 flex">
            <span className="flex items-center gap-2 flex-auto">
              <span className="truncate text-ui-base font-medium text-foreground">
                {option.label}
              </span>
              {option.meta ? (
                <span className="shrink-0 text-ui-xs text-foreground-subtlest">{option.meta}</span>
              ) : null}
            </span>
            <span className="mt-1 block truncate text-ui-xs text-foreground-subtlest">
              {isDisabled && option.disabledReason ? option.disabledReason : option.description}
            </span>
          </span>
        )}
      </button>
    </div>
  );
}
