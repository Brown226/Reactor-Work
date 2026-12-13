import type { ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";

/**
 * 市场卡片外壳（专家 / 技能共用）。
 *
 * 抽出来的原因：两个视图原来各自画一套「圆角 + 边框 + 悬浮 + 整卡点击 + 右上角动作」，
 * 改一处样式要同步两遍，密度和间距也随人手抖。连接器卡走
 * `EngineeringCapabilityCard`（设置页与市场页共用，且是只读诊断，无写操作），不复用本壳。
 *
 * 布局约定：
 *   - 整卡点击区是独立透明按钮（z-0），内容不拦截指针；标题与描述都在 z-10 层。
 *   - 右上角动作槽留给「唯一的写操作」（安装 / 召唤），常驻可见，不依赖 hover ——
 *     触屏与键盘用户拿不到 hover。
 *   - 底部 meta 行是一条 `·` 分隔的纯文本，不再用多个独立 pill（视觉噪音太大）。
 */
export function MarketCardShell({
  testId,
  openLabel,
  onOpen,
  action,
  meta,
  className,
  children,
}: {
  testId?: string;
  /** 整卡点击的无障碍名（通常用标题）。 */
  openLabel: string;
  /** 整卡点击；缺省时卡片不可点（仍可操作右上动作）。 */
  onOpen?: () => void;
  /** 右上角动作槽：安装 / 召唤 / 已安装状态。 */
  action?: ReactNode;
  /** 底部 meta 行文本（`·` 分隔）。 */
  meta?: string | null;
  /** 密度由调用方覆盖：技能卡比专家卡更紧凑（p-4 / gap-2.5）。 */
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className={cn(
        "group relative flex min-w-0 flex-col gap-3 rounded-2xl border border-card-border bg-card p-5 text-left transition-[border-color,box-shadow] duration-150 ease-out hover:border-border-hover hover:shadow-sm motion-reduce:transition-none",
        className,
      )}
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={openLabel}
          className="absolute inset-0 z-0 rounded-2xl focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
        />
      ) : null}
      {children}
      {action ? (
        <div className="absolute right-5 top-5 z-20 flex items-center gap-1.5">{action}</div>
      ) : null}
      {meta ? (
        <div className="pointer-events-none relative z-10 truncate text-ui-xs text-foreground-subtle">
          {meta}
        </div>
      ) : null}
    </div>
  );
}

/** 卡片内主按钮：安装 / 召唤 / 重试共用同一形状，避免每张卡片各写一份 class。 */
export function MarketCardPrimaryAction({
  label,
  onClick,
  disabled,
  busy,
  title,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      disabled={disabled}
      title={title}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-lg bg-foreground px-2.5 text-ui-xs font-medium text-background transition-opacity duration-150 ease-out motion-reduce:transition-none",
        "hover:opacity-90 focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none",
        disabled && "cursor-not-allowed opacity-60",
      )}
    >
      {busy ? (
        <span
          aria-hidden="true"
          className="size-3 animate-spin rounded-full border border-background/40 border-t-background motion-reduce:animate-none"
        />
      ) : null}
      {label}
    </button>
  );
}
