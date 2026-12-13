/**
 * 工程软件能力卡片：一个软件一张，展示图标、名称、接口与一句用法。
 *
 * 设置页「工程软件」与市场页「连接器」共用这一份实现，避免两处各画一遍后
 * 出现字段或状态色不一致。只做展示，不发起任何探测或连接。
 *
 * 两个变体：
 *   - `full`（市场页连接器）：40px 图标 + 右侧「打开详情」提示；整卡可点。
 *   - `compact`（设置页）：32px 图标，不带详情入口，保持原有只读语义。
 *
 * 视觉规格与图标来源见 docs/specs/marketplace-connector-card-visual.md。
 */
import type { EngineeringCapability } from "@zcode/shared";
import { ChevronRight } from "lucide-react";

import { ConnectorIcon } from "@/components/connectorIcons.js";
import { cn } from "@/components/lib/utils.js";

export interface EngineeringCapabilityCardProps {
  capability: EngineeringCapability;
  t: (id: string, values?: Record<string, string | number>) => string;
  /** 卡片密度；默认 `compact` 保持设置页原有展示。 */
  variant?: "compact" | "full";
  /** 点击打开详情；缺省时整卡不可点（设置页只读）。 */
  onOpen?: (capability: EngineeringCapability) => void;
}

export function EngineeringCapabilityCard({
  capability,
  t,
  variant = "compact",
  onOpen,
}: EngineeringCapabilityCardProps) {
  const interactive = typeof onOpen === "function";
  const full = variant === "full";

  // 元信息一行：接口必显，函数数只在有值时补上。技能包在卡片上省略——
  // 它属于详情层信息，卡片放一行会挤掉真正有用的「能干什么」。
  const meta = [
    t("settings.engineering.bridge", { name: capability.bridge }),
    capability.functionCount > 0
      ? t("settings.engineering.functionCount", { count: capability.functionCount })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const body = (
    <>
      <span className={cn("shrink-0", !capability.installed && "opacity-80")}>
        <ConnectorIcon
          server={capability.server}
          productName={capability.productName}
          size={full ? 40 : 32}
        />
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
            {capability.productName}
          </span>
          {/* 状态做成描边胶囊：原来是与名称同色的纯文字，在暗色卡上几乎没有视觉差，
              用户扫视时无法区分「已装可用」和「装了才有」。 */}
          <span
            className={cn(
              "shrink-0 rounded-full px-1.5 py-px text-ui-caption ring-1",
              capability.installed
                ? "text-green-600 ring-green-600/30 dark:text-green-400 dark:ring-green-400/30"
                : "text-foreground-subtlest ring-border",
            )}
          >
            {t(
              capability.installed
                ? "settings.engineering.installed"
                : "settings.engineering.notInstalled",
            )}
          </span>
        </span>

        <span className="mt-0.5 block truncate text-ui-caption text-foreground-subtle">{meta}</span>

        {/* hint 是「能干什么」；没有 hint 时退回可执行路径（仅 compact 变体显示路径）。 */}
        {full ? (
          capability.hint ? (
            <span className="mt-1.5 line-clamp-2 block text-ui-sm text-foreground-subtle">
              {capability.hint}
            </span>
          ) : null
        ) : capability.exePath ? (
          <span className="mt-1 block break-all text-ui-caption text-foreground-subtlest">
            {capability.exePath}
          </span>
        ) : null}
      </span>

      {full && interactive ? (
        // 与目标稿同形的方形动作块，但用 chevron 而不是「+」：本仓这里是「打开详情」，
        // 加号会暗示「安装」，而连接器是只读诊断，没有安装动作。
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-border transition-colors group-hover:bg-surface-hover group-hover:ring-border-hover">
          <ChevronRight className="size-4 text-foreground-subtle" aria-hidden="true" />
        </span>
      ) : null}
    </>
  );

  const shared = cn(
    "flex min-w-0 items-start gap-3 rounded-xl border border-border bg-surface p-3.5 text-left",
    interactive &&
      "group transition-[border-color,background-color,box-shadow,transform] duration-150 hover:-translate-y-px hover:border-border-hover hover:bg-card-selected hover:shadow-sm focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none motion-reduce:hover:translate-y-0",
  );

  if (!interactive) {
    return <div className={shared}>{body}</div>;
  }

  return (
    <button
      type="button"
      className={shared}
      onClick={() => onOpen?.(capability)}
      aria-label={t("marketplace.connector.openDetail", { name: capability.productName })}
    >
      {body}
    </button>
  );
}
