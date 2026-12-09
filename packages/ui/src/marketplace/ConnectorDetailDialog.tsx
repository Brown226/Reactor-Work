/**
 * 连接器详情弹层（docs/specs/marketplace-connector-card-visual.md）。
 *
 * 卡片上只放「图标 + 名称 + 接口 + 一句用法」，完整信息（函数数、技能包、安装路径、
 * 使用前提）收进这里。**只读诊断的边界不变**：没有安装按钮，也不由 UI 发起连接——
 * 连接是 Agent 运行时按需做的（`connect_engineering_software`）。
 *
 * 主操作「在对话里使用」与技能弹层同源：预填 `$技能名` mention + 示例用法到新会话草稿，
 * 绝不自动发送。没有技能包或宿主无新建会话通道时，这个按钮不渲染，而不是给一个死入口。
 */
import { Lightbulb, MessageCircle } from "lucide-react";
import { useMemo } from "react";
import type { EngineeringCapability } from "@zcode/shared";

import { Button } from "@/components/ui/button.js";
import { ConnectorIcon } from "@/components/connectorIcons.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export interface ConnectorDetailDialogProps {
  capability: EngineeringCapability | null;
  onClose: () => void;
  /**
   * 预填草稿（不发送）。被调用时传入 skillDir 与示例句；
   * 宿主没有新建会话通道时为 undefined（「在对话里使用」整块隐藏）。
   */
  onUse?: (capability: EngineeringCapability, prompt: string) => void;
}

/** 元信息一行：标签 + 值。值可能很长（路径），允许换行。 */
function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 gap-2 text-ui-base">
      <span className="w-20 shrink-0 text-foreground-subtle">{label}</span>
      <span className="min-w-0 flex-1 break-all text-foreground">{value}</span>
    </div>
  );
}

export function ConnectorDetailDialog({ capability, onClose, onUse }: ConnectorDetailDialogProps) {
  const { intl } = useZCodeIntl();

  // 没有技能包就没有可预填的 `$技能名`；此时不给「在对话里使用」，避免插入无意义文本。
  const canUse = Boolean(capability?.skillDir && onUse);
  const hint = capability?.hint?.trim() || "";
  // 示例问法：服务端下发的 starters 优先；老条目没有该字段时回落到单条 hint。
  // 去重并丢掉空白，避免管理台填了空行导致出现空卡片。
  const starters = useMemo(() => {
    const source = capability?.starters?.length ? capability.starters : hint ? [hint] : [];
    return [...new Set(source.map((item) => item.trim()).filter(Boolean))];
  }, [capability?.starters, hint]);

  return (
    <Dialog
      open={capability !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {capability ? (
        <DialogContent className="max-w-lg">
          <div className="flex min-w-0 items-start gap-3 pr-8">
            <ConnectorIcon
              server={capability.server}
              productName={capability.productName}
              size={40}
            />
            <DialogHeader className="min-w-0 flex-1">
              <DialogTitle className="truncate text-ui-lg font-semibold">
                {capability.productName}
              </DialogTitle>
              <p className="text-ui-sm text-foreground-subtlest">
                {intl.formatMessage({
                  id: capability.installed
                    ? "marketplace.connector.statusInstalled"
                    : "marketplace.connector.statusNotInstalled",
                })}
              </p>
            </DialogHeader>
          </div>

          {hint ? <p className="text-ui-base text-foreground-subtle">{hint}</p> : null}

          <div className="flex flex-wrap items-center gap-2">
            {canUse && capability.installed ? (
              <Button
                type="button"
                size="sm"
                onClick={() => onUse?.(capability, hint)}
              >
                {intl.formatMessage({ id: "marketplace.connector.useInChat" })}
              </Button>
            ) : null}
            {!capability.installed ? (
              // 未安装是正常态，不是错误：本仓不负责装软件，如实说明即可。
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "marketplace.connector.notInstalledHint" })}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <MetaRow
              label={intl.formatMessage({ id: "marketplace.connector.bridge" })}
              value={capability.bridge}
            />
            {capability.functionCount > 0 ? (
              <MetaRow
                label={intl.formatMessage({ id: "marketplace.connector.functions" })}
                value={String(capability.functionCount)}
              />
            ) : null}
            {capability.skillDir ? (
              <MetaRow
                label={intl.formatMessage({ id: "marketplace.connector.skillDir" })}
                value={capability.skillDir}
              />
            ) : null}
            <MetaRow
              label={intl.formatMessage({ id: "marketplace.connector.installPath" })}
              value={
                capability.exePath ||
                // 已安装却没有路径是正常情形（COM 系由 ProgID 注册判定安装，
                // exe 可能不在可枚举位置）。直接写「未检测到」会让人以为没装，
                // 与上面的「已安装」自相矛盾 —— 这里区分「没装」与「装了但路径未知」。
                intl.formatMessage({
                  id: capability.installed
                    ? "marketplace.connector.installPathUnknown"
                    : "marketplace.connector.installPathMissing",
                })
              }
            />
          </div>

          {capability.note ? (
            <p className="rounded-lg bg-surface px-3 py-2 text-ui-sm text-foreground-subtle">
              {capability.note}
            </p>
          ) : null}

          {canUse && capability.installed && starters.length > 0 ? (
            <div className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-ui-base font-medium text-foreground">
                <Lightbulb className="size-4 text-foreground-subtle" aria-hidden="true" />
                {intl.formatMessage({ id: "marketplace.connector.starters" })}
              </h4>
              {/* 多条示例逐条列出：用户常常不知道「还能干什么」，只给一条不够。
                  每条点击都把该句预填到新会话草稿，绝不自动发送。 */}
              <div className="max-h-64 space-y-1.5 overflow-y-auto">
                {starters.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    onClick={() => onUse?.(capability, starter)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-hover"
                  >
                    <span className="min-w-0 text-ui-base text-foreground">“{starter}”</span>
                    <MessageCircle
                      className="size-4 shrink-0 text-foreground-subtle"
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
