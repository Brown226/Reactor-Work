import {
  CoreErrorType,
  RunCodeInputJsonSchema,
  RunCodeInputSchema,
  RunCodeOutputJsonSchema,
  RunCodeOutputSchema,
  RUN_CODE_TOOL_NAME,
  type RunCodeInput,
  type RunCodeOutput,
} from "@zcode/contracts";
import type { ToolEntry, ToolExecutionContext } from "../types.js";
import { isRunCodeHiddenToolName } from "../run-code/catalog.js";
import { runCodeInWorker } from "../run-code/sandbox.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_CHILD_CALLS = 64;
const MAX_MODEL_OUTPUT_TOKENS = 10_000;

export const runCodeToolEntry: ToolEntry = {
  capability: "Run TypeScript code that orchestrates available tools inside an isolated worker",
  metadata: {
    name: RUN_CODE_TOOL_NAME,
    description: "Run TypeScript code in an isolated worker to orchestrate tool calls.",
    readOnly: true,
    destructive: false,
    concurrentSafe: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    // Only the wrapper is gated here. Every nested tool call re-enters the full
    // executor pipeline, so its own read/write/approval policy still applies.
    allowedInPlanMode: true,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  inputSchema: RunCodeInputJsonSchema,
  outputSchema: RunCodeOutputJsonSchema,
  runtimeInputSchema: RunCodeInputSchema,
  runtimeOutputSchema: RunCodeOutputSchema,
  handler: async (input, context) => {
    const parsed = RunCodeInputSchema.parse(input);
    const timeoutMs = Math.min(MAX_TIMEOUT_MS, parsed.timeout_ms ?? DEFAULT_TIMEOUT_MS);
    const output = await runCodeWithContext(parsed, timeoutMs, context);
    context.abortSignal?.throwIfAborted();
    return output;
  },
  formatModelContent: (output) => formatRunCodeModelContent(output),
  permission: {
    confirmationHandledByTool: true,
    permission: "tool.run_code",
    reason: "Run code that orchestrates tool calls; each nested tool call keeps its own approval policy",
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
    patternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  timeout: {
    kind: "timed",
    defaultMs: DEFAULT_TIMEOUT_MS,
    maxMs: MAX_TIMEOUT_MS,
    allowCallOverride: true,
    cleanupGraceMs: 500,
  },
  cancellation: {
    supported: true,
    cleanup: "bestEffort",
    userVisibleMessage: "run_code was cancelled",
  },
  resultBudget: {
    maxInlineBytes: 48_000,
    maxModelBytes: 48_000,
    maxModelTokens: MAX_MODEL_OUTPUT_TOKENS,
    strategy: "artifact",
    preview: { maxBytes: 48_000, direction: "head_tail" },
    artifact: { enabled: true, retention: "session" },
  },
  trace: {
    required: true,
    propagateToAdapters: false,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

async function runCodeWithContext(
  input: RunCodeInput,
  timeoutMs: number,
  context: ToolExecutionContext,
): Promise<RunCodeOutput> {
  if (!context.executeNestedTool) {
    return {
      logs: "",
      error: {
        name: "Error",
        message: "run_code nested tool executor is unavailable in this execution context",
        code: "executor_unavailable",
      },
      childCalls: [],
    };
  }
  const allowedToolNames = (context.codeModeToolNames ?? context.providerVisibleToolNames ?? []).filter(
    (name) => !isRunCodeHiddenToolName(name),
  );
  const executeNestedTool = context.executeNestedTool;
  const output = await runCodeInWorker({
    code: input.code,
    toolNames: allowedToolNames,
    parentToolCallId: context.toolCallId,
    timeoutMs,
    signal: context.abortSignal,
    maxChildCalls: MAX_CHILD_CALLS,
    callTool: async (name, toolInput, options) => {
      if (isRunCodeHiddenToolName(name)) {
        return {
          toolCallId: options.toolCallId,
          toolName: name,
          success: false,
          output: undefined,
          durationMs: 0,
          startedAt: new Date(),
          completedAt: new Date(),
          error: {
            type: CoreErrorType.ToolExecutionFailed,
            message: `Tool is not available inside run_code: ${name}`,
          },
        };
      }
      return executeNestedTool(
        { id: options.toolCallId, name, input: toolInput },
        { signal: options.signal },
      );
    },
  });
  return RunCodeOutputSchema.parse(output);
}

function formatRunCodeModelContent(output: unknown) {
  const parsed = RunCodeOutputSchema.safeParse(output);
  if (!parsed.success) return JSON.stringify(output);
  const { result, logs, error, childCalls, truncated } = parsed.data;
  const sections: string[] = [];
  if (error) {
    sections.push(`Error (${error.name}${error.code ? `: ${error.code}` : ""}): ${error.message}`);
  }
  if (result !== undefined) sections.push(`Result:\n${result}`);
  if (logs) sections.push(`Logs:\n${logs}`);
  if (childCalls.length > 0) {
    sections.push(
      `Child tool calls (${childCalls.length}): ${childCalls
        .map((call) => `${call.tool}#${call.toolCallId} ${call.success ? "ok" : "failed"} ${Math.round(call.durationMs)}ms`)
        .join(", ")}`,
    );
  }
  if (truncated) sections.push("[Output truncated by result budget]");
  return sections.length > 0 ? sections.join("\n\n") : "(run_code finished with no output)";
}
