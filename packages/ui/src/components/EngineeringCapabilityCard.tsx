/**
 * 工程软件能力卡片：一个软件一张，展示安装状态、桥接方式、函数数与技能包。
 *
 * 设置页「工程软件」与市场页「连接器」共用这一份实现，避免两处各画一遍后
 * 出现字段或状态色不一致。只做展示，不发起任何探测或连接。
 */
import type { EngineeringCapability } from "@zcode/shared";

export interface EngineeringCapabilityCardProps {
  capability: EngineeringCapability;
  t: (id: string, values?: Record<string, string | number>) => string;
}

export function EngineeringCapabilityCard({ capability, t }: EngineeringCapabilityCardProps) {
  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 truncate text-ui-base font-medium text-foreground">
          {capability.productName}
        </div>
        <span
          className={
            capability.installed
              ? "shrink-0 text-ui-caption text-green-600"
              : "shrink-0 text-ui-caption text-foreground-subtlest"
          }
        >
          {t(
            capability.installed
              ? "settings.engineering.installed"
              : "settings.engineering.notInstalled",
          )}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-ui-caption text-foreground-subtle">
        <span>{t("settings.engineering.bridge", { name: capability.bridge })}</span>
        {capability.functionCount > 0 ? (
          <span>
            {t("settings.engineering.functionCount", { count: capability.functionCount })}
          </span>
        ) : null}
        {capability.skillDir ? (
          <span>{t("settings.engineering.skill", { name: capability.skillDir })}</span>
        ) : null}
      </div>

      {capability.exePath ? (
        <p className="mt-1 break-all text-ui-caption text-foreground-subtlest">
          {capability.exePath}
        </p>
      ) : null}

      {capability.hint ? (
        <p className="mt-2 text-ui-sm text-foreground">{`“${capability.hint}”`}</p>
      ) : null}
    </div>
  );
}
