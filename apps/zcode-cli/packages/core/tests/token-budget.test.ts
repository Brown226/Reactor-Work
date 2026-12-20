import { describe, expect, it } from "vitest";
import type { ToolArtifactStorePort, ToolResultBudget, TraceContext } from "@zcode/contracts";
import { serializeOutput } from "../src/tool/executor/result-serialization.js";
import { estimateTokens } from "../src/context/utils.js";
import type { ToolExecutorDeps } from "../src/tool/executor/types.js";
import type { ToolEntry } from "../src/tool/types.js";

const trace = { traceId: "trace_test", turnId: "turn_test" } as unknown as TraceContext;
const signal = new AbortController().signal;

function entryWithBudget(budget: ToolResultBudget): ToolEntry {
  return {
    metadata: { name: "Bash" },
    resultBudget: budget,
  } as unknown as ToolEntry;
}

function depsWithArtifactStore(): { deps: ToolExecutorDeps; writes: string[] } {
  const writes: string[] = [];
  const artifactStore = {
    writeToolResultArtifact: async (input: { content: string }) => {
      writes.push(input.content);
      return { uri: "artifact://session/out.txt", path: "/tmp/tool-artifact.txt" };
    },
  } as unknown as ToolArtifactStorePort;
  return {
    deps: { sessionId: "sess_test", turnId: "turn_test", artifactStore } as unknown as ToolExecutorDeps,
    writes,
  };
}

describe("provider-visible token budget", () => {
  it("truncates large shell output with head and tail markers inside the token budget", async () => {
    const { deps, writes } = depsWithArtifactStore();
    const content = `HEAD_MARKER\n${"middle line payload data\n".repeat(2_000)}TAIL_MARKER`;
    const entry = entryWithBudget({
      maxInlineBytes: 500_000,
      maxModelBytes: 500_000,
      maxModelTokens: 500,
      strategy: "artifact",
      preview: { direction: "head_tail" },
      artifact: { enabled: true, retention: "session" },
    });

    const result = await serializeOutput(deps, content, entry, trace, "call_1", signal);

    expect(result.truncated).toBe(true);
    expect(typeof result.modelContent).toBe("string");
    const text = String(result.modelContent);
    expect(text).toContain("HEAD_MARKER");
    expect(text).toContain("TAIL_MARKER");
    expect(text).toContain("middle truncated to fit token budget");
    expect(text).toContain("maxModelTokens=500");
    expect(text).toContain("artifactPath=/tmp/tool-artifact.txt");
    expect(result.artifactPath).toBe("/tmp/tool-artifact.txt");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain("middle line payload data");
    expect(estimateTokens(text)).toBeLessThanOrEqual(540);
  });

  it("keeps content unchanged when within the token budget or budget is unset", async () => {
    const { deps } = depsWithArtifactStore();
    const short = "small output stays inline";
    const withTokenBudget = entryWithBudget({
      maxInlineBytes: 100_000,
      maxModelBytes: 100_000,
      maxModelTokens: 500,
      strategy: "truncate",
      preview: { direction: "head_tail" },
    });
    const result = await serializeOutput(deps, short, withTokenBudget, trace, "call_1", signal);
    expect(result.truncated).toBe(false);
    expect(result.modelContent).toBe(short);

    const plainEntry = entryWithBudget({
      maxInlineBytes: 100_000,
      maxModelBytes: 100_000,
      strategy: "truncate",
    });
    const long = "x".repeat(10_000);
    const plainResult = await serializeOutput(deps, long, plainEntry, trace, "call_2", signal);
    expect(plainResult.truncated).toBe(false);
    expect(plainResult.modelContent).toBe(long);
  });
});
