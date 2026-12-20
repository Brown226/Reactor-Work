import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { describe, it } from "node:test";
import type { ModelIoJsonlEntry } from "../src/model-io.js";
import {
  analyzeModelIoEntries,
  estimateTextTokens,
  writeModelIoReplayReport,
} from "../src/replay.js";

const tools = [{ type: "function", function: { name: "Read" } }];
const system = "You are a careful coding agent.";

function entry(
  messages: unknown[],
  options: {
    kind?: "full" | "delta";
    offset?: number;
    tools?: unknown[];
    usage?: Record<string, number>;
    text?: string;
    durationMs?: number;
    querySource?: string;
  } = {},
): ModelIoJsonlEntry {
  return {
    type: "model_io",
    querySource: options.querySource ?? "main_turn",
    model: "test-model",
    requestId: "req",
    attempt: 1,
    durationMs: options.durationMs ?? 100,
    request: {
      body: { model: "test-model", system, tools: options.tools ?? tools },
      messages,
      ...(options.kind ? { messagesKind: options.kind, messageOffset: options.offset ?? 0 } : {}),
    },
    response: {
      text: options.text ?? "ok",
      finishReason: "stop",
      toolCalls: [],
      ...(options.usage ? { usage: options.usage } : {}),
    },
  };
}

describe("model-io offline replay", () => {
  it("expands deltas and classifies prefix stability across requests", () => {
    const user = { role: "user", content: [{ type: "text", text: "first question" }] };
    const assistant = { role: "assistant", content: [{ type: "text", text: "first answer" }] };
    const nextUser = { role: "user", content: [{ type: "text", text: "second question" }] };
    const entries: ModelIoJsonlEntry[] = [
      entry([user], {
        kind: "full",
        offset: 0,
        usage: { inputTokens: 1_000, outputTokens: 50, totalTokens: 1_050, cacheReadTokens: 800 },
        durationMs: 120,
      }),
      entry([assistant, nextUser], {
        kind: "delta",
        offset: 1,
        usage: { inputTokens: 1_200, outputTokens: 40, totalTokens: 1_240, cacheReadTokens: 900 },
        durationMs: 80,
      }),
      entry([user, assistant, nextUser], {
        kind: "full",
        offset: 0,
        tools: [...tools, { type: "function", function: { name: "Bash" } }],
        usage: { inputTokens: 3_000, outputTokens: 30, totalTokens: 3_030, cacheReadTokens: 0 },
        durationMs: 90,
      }),
      entry([{ ...assistant, content: "edited" }, nextUser], {
        kind: "delta",
        offset: 1,
        tools: [...tools, { type: "function", function: { name: "Bash" } }],
        usage: { inputTokens: 3_100, outputTokens: 20, totalTokens: 3_120, cacheReadTokens: 0 },
        durationMs: 70,
      }),
      entry([user], {
        kind: "full",
        offset: 0,
        querySource: "session_title",
        usage: { inputTokens: 50, outputTokens: 5, totalTokens: 55, cacheReadTokens: 0 },
        durationMs: 10,
      }),
    ];

    const report = analyzeModelIoEntries(entries, { source: "fixture.jsonl" });

    equal(report.requestCount, 4);
    deepStrictEqual(
      report.requests.map((request) => request.prefix.classification),
      ["initial", "append_only", "prefix_changed_tools", "messages_changed"],
    );
    equal(report.requests[1]?.messageCount, 3);
    equal(report.requests[1]?.prefix.stablePrefixTokens, report.requests[0]?.estimated.totalInputTokens);
    equal(report.requests[2]?.prefix.firstDifferenceSection, "tools");
    equal(report.requests[2]?.prefix.stablePrefixTokens, report.requests[2]?.estimated.systemTokens);
    equal(report.requests[3]?.prefix.firstDifferenceSection, "messages");
    equal(report.requests[3]?.prefix.firstDifferenceMessageIndex, 1);
    ok((report.requests[3]?.prefix.stablePrefixTokens ?? 0) > 0);
    equal(report.prefix.counts.append_only, 1);
    equal(report.prefix.counts.prefix_changed_tools, 1);
    equal(report.prefix.counts.messages_changed, 1);
    equal(report.prefix.stableRequestCount, 1);
    equal(report.usage.inputTokens, 8_300);
    equal(report.usage.outputTokens, 140);
    equal(report.usage.cacheReadTokens, 1_700);
    equal(report.usage.requestsWithUsage, 4);
    equal(report.totalDurationMs, 360);
    equal(report.estimate.maxToolSchemaTokens, report.requests[2]?.estimated.toolSchemaTokens);
    ok(report.estimate.maxToolSchemaTokens > 0);
    ok(report.insights.some((insight) => insight.includes("rewrote the prefix")));
    ok(report.insights.some((insight) => insight.includes("zero cache reads")));
  });

  it("writes JSON and Markdown replay reports", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "zcode-replay-"));
    const inputPath = join(outDir, "model-io-fixture.jsonl");
    const entries = [
      entry([{ role: "user", content: "hello" }], {
        kind: "full",
        offset: 0,
        usage: { inputTokens: 120, outputTokens: 8, totalTokens: 128, cacheReadTokens: 64 },
        durationMs: 42,
      }),
      entry([{ role: "user", content: "hello" }], {
        kind: "full",
        offset: 0,
        usage: { inputTokens: 120, outputTokens: 8, totalTokens: 128, cacheReadTokens: 64 },
        durationMs: 42,
      }),
    ];
    await import("node:fs/promises").then(({ writeFile }) =>
      writeFile(inputPath, `${entries.map((item) => JSON.stringify(item)).join("\n")}\n`, "utf8"),
    );

    const report = await writeModelIoReplayReport({ inputPath, outDir });

    equal(report.requestCount, 2);
    const json = JSON.parse(await readFile(join(outDir, "replay_report.json"), "utf8"));
    equal(json.schemaVersion, 1);
    equal(json.prefix.counts.identical, 1);
    const markdown = await readFile(join(outDir, "replay_report.md"), "utf8");
    ok(markdown.includes("# Model-IO Offline Replay Report"));
    ok(markdown.includes("identical"));
  });

  it("estimates CJK text closer to one token per character than ASCII", () => {
    ok(estimateTextTokens("你好世界") > estimateTextTokens("abcd"));
    equal(estimateTextTokens("abcdefgh"), 2);
    equal(estimateTextTokens("你好"), 2);
  });
});
