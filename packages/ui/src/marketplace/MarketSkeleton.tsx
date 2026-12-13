import { cn } from "@/components/lib/utils.js";

/**
 * 市场首屏骨架。
 *
 * 为什么不用「加载中…」：市场首屏同时拉目录 + 状态 + 收藏，第一次通常要几百毫秒到数秒，
 * 一行文字会让页面高度突然从 0 跳到整屏，观感上是"闪一下"。骨架保持最终布局的形状，
 * 内容到达时只替换文字，不引起重排。
 *
 * 动效只做 `opacity`（`animate-pulse`），且尊重 `prefers-reduced-motion`；
 * 不做位移/缩放，避免与虚拟列表滚动叠加后抖动。
 */
export function MarketCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-testid="market-card-skeleton"
      className="flex flex-col gap-3 rounded-2xl border border-card-border bg-card p-5"
    >
      <div className="flex items-start gap-3">
        <div className="size-12 shrink-0 animate-pulse rounded-xl bg-surface motion-reduce:animate-none" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="h-4 w-2/3 animate-pulse rounded bg-surface motion-reduce:animate-none" />
          <div className="h-3 w-full animate-pulse rounded bg-surface motion-reduce:animate-none" />
        </div>
      </div>
      <div className="h-3 w-1/2 animate-pulse rounded bg-surface motion-reduce:animate-none" />
    </div>
  );
}

export function MarketSkeletonGrid({
  count = 6,
  columns = 3,
  label,
}: {
  count?: number;
  columns?: 3 | 4;
  /** 无障碍读屏文案（视觉上不可见）。 */
  label: string;
}) {
  return (
    <div
      aria-busy="true"
      data-testid="market-skeleton-grid"
      className={cn(
        "grid grid-cols-1 gap-4 sm:grid-cols-2",
        columns === 4 ? "xl:grid-cols-4" : "xl:grid-cols-3",
      )}
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <MarketCardSkeleton key={index} />
      ))}
    </div>
  );
}
