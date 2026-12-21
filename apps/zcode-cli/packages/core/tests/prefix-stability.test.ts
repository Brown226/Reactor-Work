import { describe, expect, it } from "vitest";
import type { ModelInputMessage, ModelToolContract } from "@zcode/contracts";
import {
  buildPrefixSnapshot,
  comparePrefixSnapshots,
  estimatePrefixTokens,
} from "../src/runtime/helpers/prefix-stability.js";
import { applyToolCatalogFreeze } from "../src/runtime/helpers/tool-catalog-freeze.js";

function tool(name: string, description = `${name} tool`): ModelToolContract {
  return { name, description, inputSchema: { type: "object", properties: {} } } as unknown as ModelToolContract;
}

function system(text: string): ModelInputMessage {
  return { role: "system", content: text };
}

function user(text: string): ModelInputMessage {
  return { role: "user", content: text };
}

function assistant(text: string): ModelInputMessage {
  return { role: "assistant", content: text };
}

describe("provider prefix stability", () => {
  it("classifies append-only, identical, tools/system/message changes and first differing position", () => {
    const tools = [tool("Read"), tool("Bash")];
    const first = buildPrefixSnapshot({
      messages: [system("rules"), user("hello")],
      tools,
    });
    const identical = buildPrefixSnapshot({
      messages: [system("rules"), user("hello")],
      tools: [tool("Read"), tool("Bash")],
    });
    expect(identical.hash).toBe(first.hash);
    expect(comparePrefixSnapshots(first, identical)).toMatchObject({
      classification: "identical",
      stablePrefixTokens: first.totalInputTokens,
    });

    const appended = buildPrefixSnapshot({
      messages: [system("rules"), user("hello"), assistant("hi"), user("next")],
      tools,
    });
    expect(comparePrefixSnapshots(first, appended)).toMatchObject({
      classification: "append_only",
      stablePrefixTokens: first.totalInputTokens,
      firstDifferenceSection: "messages",
      firstDifferenceMessageIndex: 1,
    });

    const toolsChanged = buildPrefixSnapshot({
      messages: [system("rules"), user("hello")],
      tools: [tool("Read"), tool("Bash"), tool("Grep")],
    });
    expect(comparePrefixSnapshots(first, toolsChanged)).toMatchObject({
      classification: "prefix_changed_tools",
      firstDifferenceSection: "tools",
      stablePrefixTokens: first.systemTokens,
    });

    const systemChanged = buildPrefixSnapshot({
      messages: [system("rules v2"), user("hello")],
      tools,
    });
    expect(comparePrefixSnapshots(first, systemChanged)).toMatchObject({
      classification: "prefix_changed_system",
      firstDifferenceSection: "system",
      stablePrefixTokens: 0,
    });

    const previous = buildPrefixSnapshot({
      messages: [system("rules"), user("hello"), assistant("hi")],
      tools,
    });
    const messageSame = buildPrefixSnapshot({
      messages: [system("rules"), user("hello"), assistant("hi")],
      tools,
    });
    expect(comparePrefixSnapshots(previous, messageSame).classification).toBe("identical");
    const edited = buildPrefixSnapshot({
      messages: [system("rules"), user("hello"), assistant("changed")],
      tools,
    });
    expect(comparePrefixSnapshots(previous, edited)).toMatchObject({
      classification: "messages_changed",
      firstDifferenceSection: "messages",
      firstDifferenceMessageIndex: 1,
      stablePrefixTokens:
        previous.systemTokens + previous.toolSchemaTokens + previous.messageTokens[0]!,
    });
  });

  it("separates system messages from conversation messages and estimates CJK tokens", () => {
    const snapshot = buildPrefixSnapshot({
      messages: [system("rules"), user("hello")],
      tools: [tool("Read")],
    });
    expect(snapshot.messageCount).toBe(1);
    expect(snapshot.toolCount).toBe(1);
    expect(snapshot.systemTokens).toBeGreaterThan(0);
    expect(snapshot.toolSchemaTokens).toBeGreaterThan(0);
    expect(snapshot.totalInputTokens).toBe(
      snapshot.systemTokens + snapshot.toolSchemaTokens + snapshot.messageTokens[0]!,
    );
    expect(estimatePrefixTokens("abcdefgh")).toBe(2);
    expect(estimatePrefixTokens("你好")).toBe(2);
    expect(comparePrefixSnapshots(undefined, snapshot)).toEqual({
      classification: "initial",
      stablePrefixTokens: snapshot.totalInputTokens,
    });
  });
});

describe("tool catalog freeze within a context window", () => {
  it("keeps declarations frozen, filters per-turn disallow lists, and notifies once per change", () => {
    const a = tool("Read");
    const b = tool("Bash");
    const c = tool("McpNew");
    const initial = applyToolCatalogFreeze({
      modelKey: "provider/model",
      fullTools: [a, b],
      disallowedToolNames: new Set(["Bash"]),
    });
    expect(initial.tools.map((entry) => entry.name)).toEqual(["Read"]);
    expect(initial.changed).toBe(false);

    const unchanged = applyToolCatalogFreeze({
      previous: initial.state,
      modelKey: "provider/model",
      fullTools: [a, b],
    });
    expect(unchanged.tools.map((entry) => entry.name)).toEqual(["Read", "Bash"]);
    expect(unchanged.changed).toBe(false);

    const added = applyToolCatalogFreeze({
      previous: unchanged.state,
      modelKey: "provider/model",
      fullTools: [a, b, c],
    });
    expect(added.tools.map((entry) => entry.name)).toEqual(["Read", "Bash"]);
    expect(added.changed).toBe(true);
    expect(added.added).toEqual(["McpNew"]);
    expect(added.removed).toEqual([]);
    expect(added.notice).toContain("McpNew");
    expect(added.notice).toContain("not callable until the next compaction");

    const repeated = applyToolCatalogFreeze({
      previous: added.state,
      modelKey: "provider/model",
      fullTools: [a, b, c],
    });
    expect(repeated.changed).toBe(false);
    expect(repeated.notice).toBeUndefined();
    expect(repeated.tools.map((entry) => entry.name)).toEqual(["Read", "Bash"]);

    const removed = applyToolCatalogFreeze({
      previous: repeated.state,
      modelKey: "provider/model",
      fullTools: [a],
    });
    expect(removed.changed).toBe(true);
    expect(removed.removed).toEqual(["Bash"]);
    expect(removed.tools.map((entry) => entry.name)).toEqual(["Read", "Bash"]);
    expect(removed.notice).toContain("Removed tools");
    expect(removed.notice).toContain("Bash");

    const modelChanged = applyToolCatalogFreeze({
      previous: removed.state,
      modelKey: "provider/other-model",
      fullTools: [a, c],
    });
    expect(modelChanged.changed).toBe(false);
    expect(modelChanged.tools.map((entry) => entry.name)).toEqual(["Read", "McpNew"]);
    expect(modelChanged.state.notifiedSignature).toBe(modelChanged.state.signature);
  });
});
