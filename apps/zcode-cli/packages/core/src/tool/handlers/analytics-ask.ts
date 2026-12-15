import {
  ANALYTICS_ASK_TOOL_NAME,
  AnalyticsAskInputJsonSchema,
  AnalyticsAskInputSchema,
  AnalyticsAskOutputJsonSchema,
  AnalyticsAskOutputSchema,
  CoreErrorType,
  createCoreError,
  type AnalyticsAskOutput,
} from "@zcode/contracts";

import type { ToolEntry, ToolHandler } from "../types.js";

const DEFAULT_TIMEOUT_MS = 120_000;
// 输出含 Server-V2 的完整行数据与 GenUI card；模型侧由 formatModelContent 限成摘要，
// 持久化/前端侧保留与 EmitUiTree 同级的 200KB 预算，避免卡片被截断。
const MAX_OUTPUT_BYTES = 200_000;
const MAX_MODEL_BYTES = 16_000;
const MAX_MODEL_PREVIEW_ROWS = 8;
const MAX_CELL_CHARS = 120;

const analyticsAskHandler: ToolHandler = async (input, context) => {
  const port = context.analyticsPort;
  if (!port) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "Analytics is unavailable: this session is not connected to a signed-in enterprise Server-V2.",
      {
        context: { toolCallId: context.toolCallId, toolName: ANALYTICS_ASK_TOOL_NAME },
        recoverable: false,
      },
    );
  }
  const parsed = AnalyticsAskInputSchema.parse(input);
  const result = await port.ask(
    { ...parsed, ...(context.sessionId ? { sessionId: context.sessionId } : {}) },
    {
      signal: context.abortSignal,
      trace: context.traceContext,
    },
  );
  return AnalyticsAskOutputSchema.parse(result);
};

function formatCell(value: unknown): string {
  if (value == null) return "";
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text;
}

function formatModelContent(output: unknown): string {
  const result = output as AnalyticsAskOutput;
  const lines = [
    `Analytics result ready (queryId=${result.queryId}, ${result.rows.length} rows${result.truncated ? ", truncated" : ""}, ${result.elapsedMs} ms).`,
    `Question: ${result.question}`,
    result.columns.length > 0
      ? `Columns: ${result.columns.map((column) => column.name).join(" | ")}`
      : "",
  ];
  if (result.rows.length > 0) {
    const preview = result.rows
      .slice(0, MAX_MODEL_PREVIEW_ROWS)
      .map((row) => row.map(formatCell).join(" | "));
    lines.push(`Preview (first ${preview.length} rows):`, ...preview);
  } else {
    lines.push("No rows returned.");
  }
  lines.push("The full result card is rendered inline in the chat; cite queryId when referring to it.");
  return lines.filter(Boolean).join("\n");
}

export const analyticsAskToolEntry: ToolEntry = {
  capability:
    "Answer a business question from the enterprise analytics semantic layer and render a GenUI result card",
  metadata: {
    name: ANALYTICS_ASK_TOOL_NAME,
    description:
      "Ask the configured enterprise analytics service a business question in natural language. " +
      "The service plans against published semantic datasets and executes a read-only query; the result includes a GenUI card with the table, metric definitions and SQL. " +
      "Use only for one concrete business number or metric, not exploratory analysis.",
    modelInstructions: [
      "Call only when the user asks for a specific business number or metric that belongs to the enterprise analytics service.",
      "Do not invent dataset ids or SQL; let the service pick from published semantic models.",
      "Follow-up questions reuse the data source bound to this conversation. Pass datasetId or dataSourceId explicitly only when the user asks to switch data source or the bound source cannot answer.",
      "The tool result includes a card rendered inline in the chat; summarize the answer in text and cite the queryId when useful.",
    ],
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    sideEffectScope: "network",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: analyticsAskHandler,
  inputSchema: AnalyticsAskInputJsonSchema,
  outputSchema: AnalyticsAskOutputJsonSchema,
  runtimeInputSchema: AnalyticsAskInputSchema,
  runtimeOutputSchema: AnalyticsAskOutputSchema,
  formatModelContent,
  permission: {
    permission: "analytics.ask",
    reason: "Ask the enterprise analytics service a read-only semantic query",
    riskLevel: "low",
    sideEffectScope: "network",
    needsApproval: false,
    patternSources: ["toolName", "input"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: MAX_OUTPUT_BYTES,
    maxModelBytes: MAX_MODEL_BYTES,
    strategy: "truncate",
    preview: { maxBytes: 4_000, direction: "head" },
  },
  timeout: { defaultMs: DEFAULT_TIMEOUT_MS, maxMs: DEFAULT_TIMEOUT_MS, allowCallOverride: false },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "AnalyticsAsk was cancelled before the result returned",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
