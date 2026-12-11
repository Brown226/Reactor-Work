/**
 * 专家介绍弹层（专家·技能市场 M1，方案 §5.4 线框）。
 * 点击专家卡片打开；动作全部转发给 P3 `IServerAgentSyncService`（经 MarketPage），
 * 安装关系真相在服务端，本组件只渲染与发命令。
 */
import { ExternalLink, Lightbulb, List, MessageCircle, UserRound, Zap } from "lucide-react";
import type { ServerAgentDefinition } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  collectEntryCategories,
  resolveMarketplaceCategoryLabelId,
} from "@/marketplace/categories.js";
import { ExpertAvatar } from "@/marketplace/ExpertAvatar.js";
import {
  buildExpertSummonPrompt,
  formatCompactCount,
  isExpertModelUnavailable,
} from "@/marketplace/expertSummon.js";

export interface ExpertDetailDialogProps {
  agent: ServerAgentDefinition | null;
  busy: boolean;
  onClose: () => void;
  onInstall: (name: string) => void;
  onUninstall: (name: string) => void;
  onToggleEnabled: (name: string, enabled: boolean) => void;
  /** starters 行点击 = 新建会话并预填；未安装或宿主无入口时为 undefined（整块隐藏）。 */
  onStarter?: (prompt: string) => void;
  /**
   * 召唤专家（M2 #1）：点击 = 用该专家组装新会话草稿（与 starters 同通道，绝不自动发送）。
   * 仅已安装专家提供（subagent mention 需本地已物化）；宿主无入口时为 undefined（按钮隐藏）。
   */
  onSummon?: (prompt: string) => void;
  /** 服务端已加载的可用模型 id；null/undefined = 未加载（不做模型可用性判定，不误报）。 */
  availableModels?: readonly string[] | null;
}

export function ExpertDetailDialog({
  agent,
  busy,
  onClose,
  onInstall,
  onUninstall,
  onToggleEnabled,
  onStarter,
  onSummon,
  availableModels = null,
}: ExpertDetailDialogProps) {
  const { intl, locale } = useZCodeIntl();
  const showStarters = Boolean(onStarter && agent && agent.starters.length > 0);
  const summonAvailable = Boolean(onSummon && agent && agent.installed);
  // M2 #1 如实提示：专家指定模型不在服务端可用列表时提示但不禁用（由用户判断）。
  const modelUnavailable = isExpertModelUnavailable(agent?.modelId ?? null, availableModels);
  const description =
    agent?.description ||
    (agent?.persona ? agent.persona.slice(0, 160) : "") ||
    intl.formatMessage({ id: "marketplace.dialog.noDescription" });
  // 标签等价于分类：合并成一份分类集合，与筛选 chip 同一套取值与文案映射。
  const categories = agent ? collectEntryCategories(agent.category, agent.tags) : [];
  const formatCategory = (value: string): string => {
    const labelId = resolveMarketplaceCategoryLabelId(value);
    return labelId ? intl.formatMessage({ id: labelId }) : value;
  };

  return (
    <Dialog
      open={agent !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {agent ? (
        <DialogContent className="max-h-[85vh] max-w-3xl gap-6 overflow-y-auto rounded-3xl p-8">
          <div className="flex min-w-0 items-start gap-5 pr-8">
            <ExpertAvatar agent={agent} className="size-20" textClassName="text-2xl" />
            <div className="min-w-0 flex-1">
              <DialogHeader className="gap-1">
                <DialogTitle className="flex min-w-0 flex-wrap items-baseline gap-2 text-2xl font-semibold">
                  <span className="truncate">{agent.title}</span>
                  {agent.author ? (
                    <span className="text-ui-lg font-normal text-foreground-subtle">
                      │ {agent.author}
                    </span>
                  ) : null}
                </DialogTitle>
              </DialogHeader>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {agent.installed ? (
                  <>
                    {summonAvailable ? (
                      <Button
                        type="button"
                        className="h-9 rounded-lg bg-foreground px-4 text-background hover:bg-foreground/90"
                        disabled={busy}
                        onClick={() =>
                          onSummon?.(buildExpertSummonPrompt(agent, intl, locale))
                        }
                      >
                        {intl.formatMessage({ id: "marketplace.dialog.summon" })}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        onToggleEnabled(agent.name, !(agent.installed && agent.installEnabled))
                      }
                    >
                      {agent.installEnabled
                        ? intl.formatMessage({ id: "marketplace.dialog.disable" })
                        : intl.formatMessage({ id: "marketplace.dialog.enable" })}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => onUninstall(agent.name)}
                    >
                      {intl.formatMessage({ id: "marketplace.dialog.uninstall" })}
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    disabled={busy}
                    onClick={() => onInstall(agent.name)}
                  >
                    {intl.formatMessage({ id: "marketplace.dialog.install" })}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {summonAvailable && modelUnavailable && agent ? (
            <p className="text-ui-xs text-warning">
              {intl.formatMessage(
                { id: "marketplace.dialog.summonModelUnavailable" },
                { model: agent.modelId ?? "" },
              )}
            </p>
          ) : null}

          <p className="text-ui-base text-foreground-subtle">{description}</p>

          {categories.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {categories.map((value) => (
                <span
                  key={value}
                  className="inline-flex min-h-6 items-center rounded-md bg-surface px-2 text-ui-sm text-foreground-subtle"
                >
                  {formatCategory(value)}
                </span>
              ))}
            </div>
          ) : null}

          <div className="grid grid-cols-3 divide-x divide-border border-y border-border py-4 text-center">
            <div className="px-3">
              <div className="text-ui-base font-medium text-foreground">—</div>
              <div className="mt-1 text-ui-xs text-foreground-subtle">
                {intl.formatMessage({ id: "marketplace.dialog.version" })}
              </div>
            </div>
            <div className="px-3">
              <div className="flex items-center justify-center gap-1 text-ui-base font-medium text-foreground">
                <Zap className="size-4" aria-hidden="true" />
                {agent.uses > 0 ? formatCompactCount(agent.uses, locale) : "—"}
              </div>
              <div className="mt-1 text-ui-xs text-foreground-subtle">
                {intl.formatMessage({ id: "marketplace.dialog.usesLabel" })}
              </div>
            </div>
            <div className="px-3">
              <div className="flex items-center justify-center gap-1 text-ui-base font-medium text-foreground">
                <UserRound className="size-4" aria-hidden="true" />
                <span className="truncate">{agent.author || "—"}</span>
                {agent.author ? <ExternalLink className="size-3.5" aria-hidden="true" /> : null}
              </div>
              <div className="mt-1 text-ui-xs text-foreground-subtle">
                {intl.formatMessage({ id: "marketplace.dialog.developer" })}
              </div>
            </div>
          </div>

          {showStarters ? (
            <div className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-ui-base font-medium text-foreground">
                <Lightbulb className="size-4 text-foreground-subtle" aria-hidden="true" />
                {intl.formatMessage({ id: "marketplace.dialog.startersExpert" })}
              </h4>
              {agent.starters.map((starter) => (
                <button
                  key={starter}
                  type="button"
                  disabled={busy}
                  onClick={() => onStarter?.(starter)}
                  className="flex w-full items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3 text-left transition-colors hover:bg-surface-hover disabled:opacity-60"
                >
                  <span className="min-w-0 truncate text-ui-base text-foreground">
                    “{starter}”
                  </span>
                  <MessageCircle
                    className="size-4 shrink-0 text-foreground-subtle"
                    aria-hidden="true"
                  />
                </button>
              ))}
            </div>
          ) : null}

          <div className="space-y-2">
            <h4 className="flex items-center gap-1.5 text-ui-base font-medium text-foreground">
              <List className="size-4 text-foreground-subtle" aria-hidden="true" />
              {intl.formatMessage({ id: "marketplace.dialog.more" })}
            </h4>
            <div className="rounded-xl bg-surface px-4 py-3 text-ui-sm text-foreground-subtle">
              ID: {agent.name}
            </div>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
