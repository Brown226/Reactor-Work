import { Code2Icon } from "lucide-react";
import { useCallback } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";
import { ToolDetailSection as DetailSection } from "@/ToolCallBlocks/session/contract.js";

const RUN_CODE_TOOL_ICON = <Code2Icon className="size-4 shrink-0 text-foreground-subtle" />;

function displayValue(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
}

export function RunCodeToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useZCodeIntl();
  const { toolCall, childToolCalls } = context.toolCallNode;
  const input =
    toolCall.input && typeof toolCall.input === "object" && !Array.isArray(toolCall.input)
      ? (toolCall.input as Record<string, unknown>)
      : undefined;
  const code = typeof input?.code === "string" ? input.code : "";
  const explicitTitle =
    typeof input?.title === "string" && input.title.trim().length > 0 ? input.title.trim() : undefined;
  const firstCodeLine = code
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const primaryText =
    explicitTitle ??
    (firstCodeLine
      ? firstCodeLine.length > 80
        ? `${firstCodeLine.slice(0, 77)}…`
        : firstCodeLine
      : toolCall.title ?? "run_code");
  const failed = toolCall.status === "failed" || Boolean(context.errorText);
  const result = failed ? context.errorText || context.statusLabel : toolCall.output;
  const hasChildren = childToolCalls.length > 0;
  const hasDetails = code.length > 0 || hasChildren || result !== undefined || context.isRunning;
  const renderContent = useCallback(
    () => (
      <div
        data-run-code-details
        className="min-w-0 space-y-3 rounded-xl border border-border bg-surface/40 p-3"
      >
        {code.length > 0 ? (
          <DetailSection
            label={intl.formatMessage({ id: "chat.toolCall.fallback.parameters" })}
            value={code}
          >
            <pre
              data-run-code-source
              className="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-ui-sm"
            >
              {code}
            </pre>
          </DetailSection>
        ) : null}
        {hasChildren ? (
          <div data-run-code-children className="min-w-0 space-y-2">
            {context.childToolList}
          </div>
        ) : null}
        {result !== undefined ? (
          <DetailSection
            label={intl.formatMessage({
              id: failed ? "chat.toolCall.fallback.error" : "chat.toolCall.fallback.result",
            })}
            value={displayValue(result)}
          >
            <pre
              data-run-code-result
              className={`max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] ${
                typeof result === "string" ? "font-sans" : "font-mono"
              }`}
            >
              {displayValue(result)}
            </pre>
          </DetailSection>
        ) : context.isRunning ? (
          <p className="text-foreground-subtlest">
            {intl.formatMessage({ id: "chat.toolCall.fallback.waiting" })}
          </p>
        ) : (
          <p className="text-foreground-subtlest">
            {intl.formatMessage({ id: "chat.toolCall.fallback.noResult" })}
          </p>
        )}
      </div>
    ),
    [code, context.childToolList, context.isRunning, failed, hasChildren, intl, result],
  );

  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={RUN_CODE_TOOL_ICON}
      showIcon={context.showIcon !== false}
      canToggle={hasDetails && (context.canToggle ?? true)}
      forceOpen={context.forceOpen ?? false}
      kindLabel="run_code"
      sourceLabel={context.sourceLabel}
      primaryText={primaryText}
      secondaryText={failed ? undefined : context.statusLabel}
      statusLabel={failed ? context.statusLabel : undefined}
      statusTooltip={failed ? context.errorText : undefined}
      showFailureStatus={failed}
      isRunning={context.isRunning}
      title={explicitTitle ?? toolCall.title}
      renderContent={hasDetails ? renderContent : undefined}
    />
  );
}
