import {
  CoreErrorType,
  UPDATE_LEDGER_TOOL_NAME,
  UpdateLedgerInputJsonSchema,
  UpdateLedgerInputSchema,
  UpdateLedgerOutputJsonSchema,
  UpdateLedgerOutputSchema,
  createCoreError,
  type UpdateLedgerOutput,
} from "@zcode/contracts";
import type { ToolEntry } from "../types.js";
import {
  formatDecisionLedgerPrompt,
  mergeDecisionLedger,
  readDecisionLedger,
  saveDecisionLedger,
} from "../../runtime/helpers/decision-ledger.js";

export const updateLedgerToolEntry: ToolEntry = {
  capability: "Persist durable constraints, decisions, dead ends and working commands for the session",
  metadata: {
    name: UPDATE_LEDGER_TOOL_NAME,
    description:
      "Record durable constraints, settled decisions, dead ends and known-working commands in the session ledger. Entries are deduplicated, survive turns and compaction, and are forwarded to Coordinator-spawned workers.",
    modelInstructions: [
      "Call UpdateLedger when the user states a binding constraint, when a technical decision is settled, when an approach is proven to be a dead end, or when you find a command that works and should be reused.",
      "Keep each entry short and factual; do not record transient progress or restate the whole plan.",
      "Use `replace: true` only when the user explicitly resets or supersedes the earlier ledger.",
    ],
    readOnly: false,
    destructive: false,
    concurrentSafe: false,
    allowedInPlanMode: true,
    timeoutMs: 10_000,
    sideEffectScope: "session",
    riskLevel: "low",
    needsApproval: false,
  },
  inputSchema: UpdateLedgerInputJsonSchema,
  outputSchema: UpdateLedgerOutputJsonSchema,
  runtimeInputSchema: UpdateLedgerInputSchema,
  runtimeOutputSchema: UpdateLedgerOutputSchema,
  handler: async (input, context) => {
    const parsed = UpdateLedgerInputSchema.parse(input);
    const sessionStore = context.sessionStore;
    if (!sessionStore?.saveSessionEntry) {
      throw createCoreError(
        CoreErrorType.ConfigurationError,
        "Session store is not configured for UpdateLedger",
        { recoverable: false },
      );
    }
    const current = await readDecisionLedger(sessionStore, context.sessionId);
    const { state, added } = mergeDecisionLedger(current, parsed.entries, {
      replace: parsed.replace === true,
    });
    if (added === 0 && parsed.replace !== true) {
      return UpdateLedgerOutputSchema.parse({
        added: 0,
        total: state.entries.length,
        entries: state.entries,
      });
    }
    await saveDecisionLedger(sessionStore, context.sessionId, state);
    return UpdateLedgerOutputSchema.parse({
      added,
      total: state.entries.length,
      entries: state.entries,
    });
  },
  formatModelContent: (output) => formatLedgerToolOutput(output),
  permission: {
    permission: "session.ledger",
    reason: "UpdateLedger records session-scoped constraints and decisions",
    riskLevel: "low",
    sideEffectScope: "session",
    needsApproval: false,
    patternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: 16_000,
    maxModelBytes: 8_000,
    strategy: "truncate",
    preview: { maxBytes: 8_000, direction: "head" },
  },
  timeout: {
    kind: "timed",
    defaultMs: 10_000,
    maxMs: 10_000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "UpdateLedger was cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: false,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

function formatLedgerToolOutput(output: unknown): string {
  const parsed = UpdateLedgerOutputSchema.parse(output);
  const ledger = formatDecisionLedgerPrompt(
    parsed.entries.length > 0 ? { version: 1, entries: parsed.entries } : undefined,
  );
  const header =
    parsed.added > 0
      ? `Ledger updated: +${parsed.added} (total ${parsed.total}).`
      : `Ledger unchanged (total ${parsed.total}).`;
  return ledger ? `${header}\n${ledger}` : header;
}
