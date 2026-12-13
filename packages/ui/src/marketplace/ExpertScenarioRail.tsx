import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ServerAgentDefinition } from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ExpertAvatar } from "@/marketplace/ExpertAvatar.js";
import {
  EXPERT_SCENARIO_ARTWORK,
  EXPERT_SCENARIO_MIN_COUNT,
  type ExpertScenario,
} from "@/marketplace/expertScenarios.js";

/**
 * 专家广场顶部「按场景浏览」横滑栏。
 *
 * 与下方全量卡片网格是两层信息组织：这里回答「我要干什么」，网格回答「都有谁」。
 * 场景少于 2 个时直接不渲染——只有一个场景时它和分类 chips 完全重复。
 *
 * 交互细节都来自一个约束：**场景卡数量会随服务端分类增长，不能假设一屏放得下**。
 * 因此容器固定一屏 3 张、横向 snap 滚动，左右各一个渐变遮罩 + 圆形箭头，
 * 箭头是否出现由 `ResizeObserver` + `scroll` 实测决定，而不是写死数量。
 */
export function ExpertScenarioRail({
  scenarios,
  onPick,
}: {
  scenarios: readonly ExpertScenario[];
  /** 点场景内的专家：已安装且宿主支持新建会话时直接召唤，否则打开详情。 */
  onPick: (agent: ServerAgentDefinition, scenarioId: string) => void;
}) {
  const { intl } = useZCodeIntl();
  const railRef = useRef<HTMLDivElement>(null);
  const [canBack, setCanBack] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const syncScrollState = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    setCanBack(rail.scrollLeft > 2);
    setCanNext(rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 2);
  }, []);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    syncScrollState();
    rail.addEventListener("scroll", syncScrollState, { passive: true });
    // 容器宽度变化（窗口缩放、侧边栏折叠、语言切换换了文案）都会改变「还放不放得下」。
    const observer = new ResizeObserver(syncScrollState);
    observer.observe(rail);
    return () => {
      rail.removeEventListener("scroll", syncScrollState);
      observer.disconnect();
    };
  }, [syncScrollState, scenarios]);

  if (scenarios.length < EXPERT_SCENARIO_MIN_COUNT) return null;

  const label = intl.formatMessage({ id: "marketplace.scenario.railLabel" });

  return (
    <section aria-label={label} className="relative min-w-0">
      <div
        ref={railRef}
        role="group"
        tabIndex={0}
        aria-label={label}
        data-testid="marketplace-expert-scenarios"
        className="grid snap-x snap-proximity auto-cols-[max(min(260px,100%),calc((100%_-_2rem)/3))] grid-flow-col gap-4 overflow-x-auto overscroll-x-contain rounded-2xl pb-1 outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused [scrollbar-width:none]"
      >
        {scenarios.map((scenario) => {
          const artwork = EXPERT_SCENARIO_ARTWORK[scenario.id];
          return (
            <div
              key={scenario.id}
              data-testid={`marketplace-expert-scenario-${scenario.id}`}
              className="relative isolate snap-start overflow-hidden rounded-2xl border border-card-border bg-card p-4"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-b from-surface to-transparent"
              />
              {artwork ? (
                <img
                  src={artwork}
                  alt=""
                  draggable={false}
                  className="pointer-events-none absolute -right-1 -top-3 -z-10 size-24 select-none object-contain opacity-70"
                />
              ) : null}
              <h4
                className={
                  artwork
                    ? "max-w-[calc(100%-4.5rem)] truncate text-ui-lg font-semibold text-foreground"
                    : "truncate text-ui-lg font-semibold text-foreground"
                }
                title={scenario.label}
              >
                {scenario.label}
              </h4>
              <div className="mt-2 flex min-w-0 flex-col">
                {scenario.agents.map((agent) => (
                  <button
                    key={agent.id}
                    type="button"
                    data-expert-id={agent.name}
                    data-expert-scenario={scenario.id}
                    onClick={() => onPick(agent, scenario.id)}
                    onFocus={(event) =>
                      event.currentTarget.scrollIntoView({
                        block: "nearest",
                        inline: "nearest",
                        behavior: "smooth",
                      })
                    }
                    className="group/agent -mx-2 flex min-h-9 w-[calc(100%+1rem)] items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
                  >
                    <ExpertAvatar agent={agent} className="size-6" />
                    <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground">
                      {agent.title}
                    </span>
                    {agent.installed ? (
                      <span className="shrink-0 text-ui-xs text-foreground-subtle">
                        {intl.formatMessage({ id: "marketplace.card.installed" })}
                      </span>
                    ) : null}
                    <ChevronRight
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-foreground-subtle opacity-50 transition-opacity group-hover/agent:opacity-100"
                    />
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {canBack ? (
        <div className="pointer-events-none absolute inset-y-0 left-0 flex w-10 items-center bg-gradient-to-r from-background via-background/80 to-transparent">
          <button
            type="button"
            aria-label={intl.formatMessage({ id: "marketplace.scenario.previous" })}
            onClick={() =>
              railRef.current?.scrollBy({
                left: -railRef.current.clientWidth * 0.8,
                behavior: "smooth",
              })
            }
            className="pointer-events-auto flex size-7 items-center justify-center rounded-full border border-border bg-card text-foreground-subtle shadow-sm transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
          >
            <ChevronLeft aria-hidden="true" className="size-4" />
          </button>
        </div>
      ) : null}

      {canNext ? (
        <div className="pointer-events-none absolute inset-y-0 right-0 flex w-10 items-center justify-end bg-gradient-to-l from-background via-background/80 to-transparent">
          <button
            type="button"
            aria-label={intl.formatMessage({ id: "marketplace.scenario.next" })}
            onClick={() =>
              railRef.current?.scrollBy({
                left: railRef.current.clientWidth * 0.8,
                behavior: "smooth",
              })
            }
            className="pointer-events-auto flex size-7 items-center justify-center rounded-full border border-border bg-card text-foreground-subtle shadow-sm transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none"
          >
            <ChevronRight aria-hidden="true" className="size-4" />
          </button>
        </div>
      ) : null}
    </section>
  );
}
