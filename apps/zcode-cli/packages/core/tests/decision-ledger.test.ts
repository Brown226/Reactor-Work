import { describe, expect, it } from "vitest";
import {
  SESSION_ENTRY_DECISION_LEDGER,
  createSessionId,
  createToolCallId,
} from "@zcode/contracts";
import {
  DECISION_LEDGER_MAX_ENTRIES,
  formatDecisionLedgerPrompt,
  mergeDecisionLedger,
  readDecisionLedger,
  withCoordinatorLedgerPrompt,
} from "../src/runtime/helpers/decision-ledger.js";
import { clearPromptSnapshot } from "../src/runtime/helpers/prompt-snapshot.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createTestModelSelection } from "./test-model-selection.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createRecordingSubagentSessionStore } from "./subagent-test-store.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content ?? "");
  return content
    .map((block) =>
      block && typeof block === "object" && "text" in block ? String(block.text) : "",
    )
    .join("\n");
}

describe("constraint decision ledger", () => {
  it("deduplicates entries, reserves constraints during trimming, and formats deterministically", () => {
    const first = mergeDecisionLedger(undefined, [
      { kind: "decision", text: "Use pnpm workspaces", reason: "repo convention" },
      { kind: "constraint", text: "Default runtime stays ZCode" },
      { kind: "dead_end", text: "MiniMax kernel replacement" },
      { kind: "decision", text: "  use   PNPM   workspaces " },
    ]);
    expect(first.added).toBe(3);
    expect(first.state.entries).toHaveLength(3);
    const prompt = formatDecisionLedgerPrompt(first.state);
    expect(prompt).toContain("- [constraint] Default runtime stays ZCode");
    expect(prompt).toContain("- [decision] Use pnpm workspaces — repo convention");
    expect(prompt.indexOf("[constraint]")).toBeLessThan(prompt.indexOf("[decision]"));
    expect(prompt.indexOf("[decision]")).toBeLessThan(prompt.indexOf("[dead_end]"));

    const second = mergeDecisionLedger(first.state, [
      { kind: "decision", text: "use pnpm workspaces" },
      { kind: "command", text: "pnpm --filter @zcode/core typecheck" },
    ]);
    expect(second.added).toBe(1);
    expect(second.state.entries).toHaveLength(4);

    const huge = mergeDecisionLedger(undefined, [
      ...Array.from({ length: 4 }, (_, index) => ({
        kind: "constraint" as const,
        text: `constraint ${index}`,
      })),
      ...Array.from({ length: DECISION_LEDGER_MAX_ENTRIES + 6 }, (_, index) => ({
        kind: "decision" as const,
        text: `decision ${index}`,
      })),
    ]);
    expect(huge.state.entries).toHaveLength(DECISION_LEDGER_MAX_ENTRIES);
    expect(huge.state.entries.filter((entry) => entry.kind === "constraint")).toHaveLength(4);
    expect(huge.state.entries.some((entry) => entry.text === "decision 0")).toBe(false);
  });

  it("bounds formatted ledger size with an explicit omission footer", () => {
    const merged = mergeDecisionLedger(
      undefined,
      Array.from({ length: 20 }, (_, index) => ({
        kind: "constraint" as const,
        text: `Constraint number ${index} ${"x".repeat(80)}`,
      })),
    );
    const prompt = formatDecisionLedgerPrompt(merged.state, 700);
    expect(prompt.length).toBeLessThanOrEqual(800);
    expect(prompt).toContain("earlier ledger entries omitted");
  });

  it("UpdateLedger tool persists entries, deduplicates, supports replace, and stays config-gated", async () => {
    const store = createRecordingSubagentSessionStore();
    const sessionId = createSessionId("ledger-tool");
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "yolo",
        modelSelection: createTestModelSelection("test/model"),
        titleGeneration: { enabled: false },
        workingDirectory: "/workspace",
        decisionLedger: { enabled: true },
      },
      { sessionStore: store, eventStore: createTestSessionEventStore(), modelFactory: createTestModelFactory({}) },
    );
    expect(runtime.getTools().some((tool) => tool.name === "UpdateLedger")).toBe(true);

    const input = {
      entries: [
        { kind: "constraint", text: "Do not touch the real database" },
        { kind: "decision", text: "Use isolated launch home" },
        { kind: "dead_end", text: "Redirecting USERPROFILE for Electron" },
        { kind: "command", text: "pnpm --filter @zcode/core typecheck" },
      ],
    };
    const first = await runtime.getToolExecutor().execute({
      id: createToolCallId("ledger-add"),
      name: "UpdateLedger",
      input,
    });
    expect(first.success).toBe(true);
    expect(first.output).toMatchObject({ added: 4, total: 4 });
    expect(String(first.modelContent)).toContain("Ledger updated: +4");

    const persisted = await readDecisionLedger(store, sessionId);
    expect(persisted?.entries.map((entry) => entry.kind)).toEqual([
      "constraint",
      "decision",
      "dead_end",
      "command",
    ]);
    const entries = await store.sessionEntries!({
      sessionID: sessionId,
      type: SESSION_ENTRY_DECISION_LEDGER,
    });
    expect(entries).toHaveLength(1);

    const duplicate = await runtime.getToolExecutor().execute({
      id: createToolCallId("ledger-dup"),
      name: "UpdateLedger",
      input,
    });
    expect(duplicate.output).toMatchObject({ added: 0, total: 4 });

    const replaced = await runtime.getToolExecutor().execute({
      id: createToolCallId("ledger-replace"),
      name: "UpdateLedger",
      input: { entries: [{ kind: "constraint", text: "Only constraint" }], replace: true },
    });
    expect(replaced.output).toMatchObject({ added: 1, total: 1 });
    expect((await readDecisionLedger(store, sessionId))?.entries[0]?.text).toBe("Only constraint");

    const disabled = createTestAgentRuntime(
      createSessionId("ledger-disabled"),
      {
        mode: "yolo",
        modelSelection: createTestModelSelection("test/model"),
        titleGeneration: { enabled: false },
        workingDirectory: "/workspace",
        decisionLedger: { enabled: false },
      },
      { eventStore: createTestSessionEventStore(), modelFactory: createTestModelFactory({}) },
    );
    expect(disabled.getTools().some((tool) => tool.name === "UpdateLedger")).toBe(false);
  });

  it("injects the ledger into main-turn context, avoids duplicates, and re-injects after compaction", async () => {
    const store = createRecordingSubagentSessionStore();
    const sessionId = createSessionId("ledger-turn-injection");
    const requestTexts: string[] = [];
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "yolo",
        modelSelection: createTestModelSelection("test/model"),
        titleGeneration: { enabled: false },
        compact: { enabled: false },
        workingDirectory: "/workspace",
        decisionLedger: { enabled: true },
      },
      {
        sessionStore: store,
        eventStore: createTestSessionEventStore(),
        modelFactory: createTestModelFactory({
          async generateText(request) {
            requestTexts.push(request.messages.map((message) => contentToText(message.content)).join("\n"));
            return {
              text: "done",
              finishReason: "stop",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        }),
      },
    );
    await runtime.getToolExecutor().execute({
      id: createToolCallId("ledger-turn-write"),
      name: "UpdateLedger",
      input: {
        entries: [
          { kind: "constraint", text: "Keep default ZCode path" },
          { kind: "dead_end", text: "Kernel swap" },
        ],
      },
    });

    await runtime.executeTurn("first task");
    const firstPrompt = requestTexts.at(-1) ?? "";
    expect(firstPrompt).toContain("Decision ledger for this session");
    expect(firstPrompt).toContain("[constraint] Keep default ZCode path");
    expect(firstPrompt.match(/Decision ledger for this session/g) ?? []).toHaveLength(1);

    await runtime.executeTurn("second task");
    const secondPrompt = requestTexts.at(-1) ?? "";
    expect(secondPrompt.match(/Decision ledger for this session/g) ?? []).toHaveLength(1);

    // Simulate a compaction boundary: the ledger reminder must be re-injected even if unchanged.
    await clearPromptSnapshot(runtime as unknown as AgentRuntimeInternal, runtime.rootTraceContext);
    await runtime.executeTurn("after compaction");
    const thirdPrompt = requestTexts.at(-1) ?? "";
    expect(thirdPrompt.match(/Decision ledger for this session/g) ?? []).toHaveLength(2);
    expect(thirdPrompt).toContain("[dead_end] Kernel swap");
  });

  it("forwards the coordinator ledger into worker prompts", async () => {
    const store = createRecordingSubagentSessionStore();
    const sessionId = createSessionId("ledger-worker-handoff");
    const state = mergeDecisionLedger(undefined, [
      { kind: "constraint", text: "Do not modify user unstaged files" },
      { kind: "decision", text: "Use worktree branch rust" },
    ]).state;
    await store.saveSessionEntry!({
      id: `${sessionId}:runtime-decision-ledger`,
      sessionID: sessionId,
      type: SESSION_ENTRY_DECISION_LEDGER,
      touchSession: false,
      time: { created: 1, updated: 1 },
      data: state,
    });
    const prompt = await withCoordinatorLedgerPrompt(store, sessionId, "Inspect the parser module");
    expect(prompt).toContain("<coordinator_ledger>");
    expect(prompt).toContain("[constraint] Do not modify user unstaged files");
    expect(prompt).toContain("[decision] Use worktree branch rust");
    expect(prompt).toContain("Inspect the parser module");
    expect(prompt).toContain("report it concisely to the coordinator");
    expect(await withCoordinatorLedgerPrompt(undefined, sessionId, "plain")).toBe("plain");
  });
});
