import { describe, expect, it } from "vitest";
import { createSessionId, createToolCallId } from "@zcode/contracts";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createTestModelSelection } from "./test-model-selection.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { MemoryFileSystem } from "./memory-test-utils.js";
import { searchProjectMemories } from "../src/memory/recall/search.js";

const ROOT = "/tmp/recall-memory-test-root";
const FILES = {
  [`${ROOT}/deploy.md`]: [
    "---",
    "description: Deployment constraints and release checklist for the desktop app",
    "metadata:",
    "  type: project",
    "---",
    "",
    "The desktop app release must use isolated storage and never touch the real production database.",
    "发布前必须隔离生产数据库并验证安装包。",
    "Release checklist: run typecheck, build the agent bundle, and verify the packaged installer.",
  ].join("\n"),
  [`${ROOT}/feedback.md`]: [
    "---",
    "description: User feedback about concise Chinese responses",
    "metadata:",
    "  type: feedback",
    "---",
    "",
    "The user prefers concise Chinese responses and wants evidence before claims.",
  ].join("\n"),
  [`${ROOT}/editor.md`]: [
    "---",
    "description: Editor workflow reference for TypeScript projects",
    "metadata:",
    "  type: reference",
    "---",
    "",
    "Use the workspace TypeScript compiler and avoid running tests from the repository root.",
  ].join("\n"),
};

describe("on-demand memory retrieval", () => {
  it("ranks memories by BM25-style relevance with snippets and type filters", async () => {
    const fs = new MemoryFileSystem(FILES);
    const result = await searchProjectMemories({
      fileSystem: fs,
      rootDir: ROOT,
      query: "desktop release database isolation",
      maxResults: 2,
    });
    expect(result.matches[0]?.filename).toBe("deploy.md");
    expect(result.matches[0]?.type).toBe("project");
    expect(result.matches[0]?.snippet.toLowerCase()).toContain("database");
    expect(result.totalCandidates).toBeGreaterThanOrEqual(1);
    expect(result.matches.length).toBeLessThanOrEqual(2);

    const filtered = await searchProjectMemories({
      fileSystem: fs,
      rootDir: ROOT,
      query: "concise responses",
      type: "feedback",
    });
    expect(filtered.matches.map((match) => match.filename)).toEqual(["feedback.md"]);

    const chinese = await searchProjectMemories({
      fileSystem: fs,
      rootDir: ROOT,
      query: "隔离 生产 数据库",
    });
    expect(chinese.matches[0]?.filename).toBe("deploy.md");

    const empty = await searchProjectMemories({
      fileSystem: fs,
      rootDir: ROOT,
      query: "nonexistentzzzz",
    });
    expect(empty.matches).toEqual([]);
    expect(empty.totalCandidates).toBe(0);
  });

  it("exposes RecallMemory only in on-demand mode and returns model content", async () => {
    const fs = new MemoryFileSystem(FILES);
    const onDemand = createTestAgentRuntime(
      createSessionId("recall-on-demand"),
      {
        mode: "yolo",
        modelSelection: createTestModelSelection("test/model"),
        titleGeneration: { enabled: false },
        workingDirectory: "/workspace",
        memory: { enabled: true, retrieval: "on_demand", cliStorageRoot: "/tmp/zcode-cli" },
      },
      {
        eventStore: createTestSessionEventStore(),
        fileSystemPort: fs,
        memoryRoot: ROOT,
        modelFactory: createTestModelFactory({}),
      },
    );
    expect(onDemand.getTools().some((tool) => tool.name === "RecallMemory")).toBe(true);
    const result = await onDemand.getToolExecutor().execute({
      id: createToolCallId("recall-memory-tool"),
      name: "RecallMemory",
      input: { query: "desktop release database", max_results: 1 },
    });
    expect(result.error).toBeUndefined();
    expect(result.output).toMatchObject({
      matches: [{ filename: "deploy.md", type: "project" }],
      truncated: false,
    });
    expect(String(result.modelContent)).toContain("Full memory:");
    expect(String(result.modelContent)).toContain("deploy.md");

    const indexMode = createTestAgentRuntime(
      createSessionId("recall-index-mode"),
      {
        mode: "yolo",
        modelSelection: createTestModelSelection("test/model"),
        titleGeneration: { enabled: false },
        workingDirectory: "/workspace",
        memory: { enabled: true, cliStorageRoot: "/tmp/zcode-cli" },
      },
      {
        eventStore: createTestSessionEventStore(),
        fileSystemPort: fs,
        memoryRoot: ROOT,
        modelFactory: createTestModelFactory({}),
      },
    );
    expect(indexMode.getTools().some((tool) => tool.name === "RecallMemory")).toBe(false);
  });

  it("omits MEMORY.md index injection in on-demand mode", async () => {
    const fs = new MemoryFileSystem({
      ...FILES,
      [`${ROOT}/MEMORY.md`]: "- [deploy](deploy.md): deployment notes",
    });
    const prompts: string[] = [];
    const runtime = createTestAgentRuntime(
      createSessionId("recall-on-demand-context"),
      {
        mode: "yolo",
        modelSelection: createTestModelSelection("test/model"),
        titleGeneration: { enabled: false },
        compact: { enabled: false },
        workingDirectory: "/workspace",
        memory: { enabled: true, retrieval: "on_demand", cliStorageRoot: "/tmp/zcode-cli" },
      },
      {
        eventStore: createTestSessionEventStore(),
        fileSystemPort: fs,
        memoryRoot: ROOT,
        modelFactory: createTestModelFactory({
          async generateText(request) {
            prompts.push(
              request.messages
                .map((message) =>
                  typeof message.content === "string"
                    ? message.content
                    : JSON.stringify(message.content),
                )
                .join("\n"),
            );
            return {
              text: "done",
              finishReason: "stop",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        }),
      },
    );
    await runtime.executeTurn("release checklist");
    expect(prompts.at(-1) ?? "").not.toContain("[deploy](deploy.md)");
  });
});
