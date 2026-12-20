import {
  CoreErrorType,
  RECALL_MEMORY_TOOL_NAME,
  RecallMemoryInputJsonSchema,
  RecallMemoryInputSchema,
  RecallMemoryOutputJsonSchema,
  RecallMemoryOutputSchema,
  createCoreError,
} from "@zcode/contracts";
import type { ToolEntry } from "../types.js";
import { searchProjectMemories } from "../../memory/recall/search.js";

export const recallMemoryToolEntry: ToolEntry = {
  capability: "Search project memory files on demand and return ranked snippets",
  metadata: {
    name: RECALL_MEMORY_TOOL_NAME,
    description:
      "Search project memory files on demand and return the most relevant memories with short snippets and file paths. Use this before asking the user to repeat earlier feedback, constraints, project context, or references; then Read the returned file only when the full detail is needed.",
    modelInstructions: [
      "Start with a focused natural-language query or keywords; use `type` to narrow to user, feedback, project, or reference memories when helpful.",
      "Treat snippets as leads: open the returned file with Read before relying on exact wording or editing memory.",
    ],
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 15_000,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  inputSchema: RecallMemoryInputJsonSchema,
  outputSchema: RecallMemoryOutputJsonSchema,
  runtimeInputSchema: RecallMemoryInputSchema,
  runtimeOutputSchema: RecallMemoryOutputSchema,
  handler: async (input, context) => {
    const parsed = RecallMemoryInputSchema.parse(input);
    if (!context.memoryRoot) {
      throw createCoreError(
        CoreErrorType.ConfigurationError,
        "Project memory is not enabled for this session",
        { recoverable: false },
      );
    }
    if (!context.fileSystemPort) {
      throw createCoreError(
        CoreErrorType.ConfigurationError,
        "FileSystemPort is not configured for RecallMemory",
        { recoverable: false },
      );
    }
    const result = await searchProjectMemories({
      fileSystem: context.fileSystemPort,
      rootDir: context.memoryRoot,
      query: parsed.query,
      ...(parsed.max_results === undefined ? {} : { maxResults: parsed.max_results }),
      ...(parsed.type ? { type: parsed.type } : {}),
      signal: context.abortSignal,
    });
    return RecallMemoryOutputSchema.parse({ query: parsed.query, ...result });
  },
  formatModelContent: (output) => formatRecallMemoryOutput(output),
  permission: {
    permission: "memory.recall",
    reason: "RecallMemory reads project memory files",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: 24_000,
    maxModelBytes: 12_000,
    strategy: "truncate",
    preview: { maxBytes: 12_000, direction: "head" },
  },
  timeout: {
    kind: "timed",
    defaultMs: 15_000,
    maxMs: 15_000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "bestEffort",
    userVisibleMessage: "RecallMemory was cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: false,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

function formatRecallMemoryOutput(output: unknown): string {
  const parsed = RecallMemoryOutputSchema.parse(output);
  if (parsed.matches.length === 0) {
    return `No project memories matched "${parsed.query}". Try different keywords or omit the type filter.`;
  }
  const lines = parsed.matches.map((match, index) => {
    const kind = match.type ? `[${match.type}] ` : "";
    const description = match.description ? ` — ${match.description}` : "";
    return [
      `${index + 1}. ${kind}${match.filename}${description} (score ${match.score})`,
      `   ${match.snippet}`,
      `   Full memory: ${match.filePath}`,
    ].join("\n");
  });
  const footer = parsed.truncated
    ? `\nTop ${parsed.matches.length} of ${parsed.totalCandidates} matching memories. Narrow the query or use Read for full contents.`
    : "";
  return `${lines.join("\n")}${footer}`;
}
