import { describe, expect, it } from "vitest";
import type {
  Model,
  ModelToolContract,
  ToolSearchCandidate,
  ToolSearchExecutionContext,
} from "@zcode/contracts";
import { createTestRuntimeModel } from "./test-runtime-model.js";
import {
  AUTO_TOOL_SEARCH_MAX_EXTENSION_TOOLS,
  buildToolExposure,
  buildToolSearchAnnouncement,
} from "../src/tool/search/exposure.js";
import {
  renderDeferredToolCatalog,
  renderToolSearchAnnouncement,
} from "../src/tool/search/description.js";
import { searchTools } from "../src/tool/search/search.js";
import { coerceDeferredToolInput } from "../src/tool/search/input-coercion.js";
import { resolveDeferredToolCall } from "../src/tool/deferred-call.js";
import { estimateTokens } from "../src/context/utils.js";
import { toolSearchToolEntry } from "../src/tool/handlers/tool-search.js";
import { deferredToolCallEntry } from "../src/tool/handlers/deferred-tool-call.js";
import { readToolEntry } from "../src/tool/handlers/read.js";
import type { ToolEntry } from "../src/tool/types.js";
import type { ToolRegistry } from "../src/tool/registry.js";

const model: Model = {
  ...createTestRuntimeModel({
    generateText: async () => ({ text: "", finishReason: "stop", usage: {} }),
  }),
  properties: {
    ...createTestRuntimeModel({
      generateText: async () => ({ text: "", finishReason: "stop", usage: {} }),
    }).properties,
    supportsToolCall: true,
  },
};

function contract(name: string, description = `${name} description`): ModelToolContract {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: {
        input: { type: "string", description: `${name} input` },
      },
      required: ["input"],
    },
  } as unknown as ModelToolContract;
}

function fakeRegistry(
  extensionNames: readonly string[],
  extraEntries: ReadonlyArray<ToolEntry> = [],
): Pick<ToolRegistry, "get"> {
  const entries = new Map<string, Partial<ToolEntry>>();
  for (const name of ["ToolSearch", "Read", "DeferredToolCall"]) {
    entries.set(name, { aliases: [], metadata: { name, description: `${name} core` } });
  }
  for (const name of extensionNames) {
    const toolName = name.split("__").slice(2).join("__") || name;
    entries.set(name, {
      aliases: [],
      metadata: {
        name,
        description: `${name} extension tool`,
        mcpPresentation: { serverName: "srv", toolName },
      },
    });
  }
  for (const entry of extraEntries) {
    entries.set(entry.metadata.name, entry);
  }
  return {
    get: (name: string) => entries.get(name) as ToolEntry | undefined,
  };
}

describe("auto-threshold Tool Search", () => {
  it("stays off for small catalogs and activates Local tool search when extension tools exceed the cap", () => {
    const coreTools = [
      contract("ToolSearch"),
      contract("DeferredToolCall"),
      contract("Read"),
    ];
    const small = buildToolExposure({
      model,
      mode: "off",
      tools: coreTools,
      registry: fakeRegistry([]),
      entries: [],
    });
    expect(small.enabled).toBe(false);
    expect(small.context.mode).toBe("off");
    expect(small.tools.map((tool) => tool.name)).toEqual(["Read"]);

    const extensionNames = Array.from(
      { length: AUTO_TOOL_SEARCH_MAX_EXTENSION_TOOLS + 1 },
      (_, index) => `mcp__srv__tool_${index}`,
    );
    const tools = [...coreTools, ...extensionNames.map((name) => contract(name))];
    const registry = fakeRegistry(extensionNames);
    const exposed = buildToolExposure({
      model,
      mode: "off",
      tools,
      registry,
      entries: [],
    });
    expect(exposed.enabled).toBe(true);
    expect(exposed.context.mode).toBe("local");
    expect(exposed.tools.map((tool) => tool.name)).toContain("LocalToolSearch");
    expect(exposed.tools.map((tool) => tool.name)).toContain("DeferredToolCall");
    expect(exposed.tools.map((tool) => tool.name)).toContain("Read");
    expect(exposed.tools.map((tool) => tool.name)).not.toContain("mcp__srv__tool_0");
    expect(exposed.context.catalog.filter((tool) => tool.deferred)).toHaveLength(65);

    const announcement = buildToolSearchAnnouncement({
      model,
      mode: "off",
      tools,
      registry,
      entries: [],
    });
    expect(announcement?.content).toContain("Deferred tool catalog");
    expect(announcement?.content).toContain("srv (65):");
    expect(announcement?.content).toContain("LocalToolSearch");
  });

  it("keeps the server-grouped catalog compact within its token budget", () => {
    const catalog: ToolSearchCandidate[] = Array.from({ length: 200 }, (_, index) => ({
      name: `mcp__server_${index % 4}__very_long_extension_tool_name_${index}`,
      mcp: { serverName: `server_${index % 4}`, toolName: `tool_${index}` },
      description: "extension",
      deferred: true,
    }));
    const summary = renderDeferredToolCatalog(catalog, 2_000)!;
    expect(summary).toContain("server_0 (50):");
    expect(summary).toContain("more");
    expect(estimateTokens(summary)).toBeLessThanOrEqual(2_100);
  });
});

describe("BM25 tool search with CJK aliases and exact names", () => {
  const catalog: ToolSearchCandidate[] = [
    { name: "Read", deferred: true, description: "Read files from disk" },
    {
      name: "mcp__slack__send_message",
      mcp: { serverName: "slack", toolName: "send_message" },
      deferred: true,
      description: "Send messages to Slack channels",
    },
    {
      name: "mcp__slack__search",
      mcp: { serverName: "slack", toolName: "search" },
      deferred: true,
      description: "Search Slack messages",
    },
    {
      name: "mcp__comms__send",
      mcp: { serverName: "comms", toolName: "send" },
      deferred: true,
      description: "Send to slack",
    },
  ];

  it("ranks exact and name matches ahead of description matches", () => {
    expect(searchTools("slack send", catalog)[0]).toBe("mcp__slack__send_message");
    expect(searchTools("send_message", catalog)[0]).toBe("mcp__slack__send_message");
    expect(searchTools("+slack send", catalog)).toContain("mcp__comms__send");
    expect(searchTools("not-a-real-tool", catalog)).toEqual([]);
  });

  it("expands Chinese queries to English catalog terms", () => {
    expect(searchTools("发送消息", catalog)).toContain("mcp__slack__send_message");
    expect(searchTools("读取文件", catalog)).toEqual(["Read"]);
    expect(searchTools("搜索消息", catalog)).toContain("mcp__slack__search");
  });

  it("renders grouped catalog snapshots without changing legacy small announcements", () => {
    const legacy = renderToolSearchAnnouncement(
      { addedNames: ["Read"], removedNames: [], readdedNames: [] },
      "local",
    );
    expect(legacy).toContain("Read");
    expect(legacy).not.toContain("Deferred tool catalog");
  });
});

describe("deferred tool input type repair", () => {
  const schema = {
    type: "object",
    properties: {
      count: { type: "integer" },
      enabled: { type: "boolean" },
      options: {
        type: "object",
        properties: { limit: { type: "number" } },
      },
      ids: { type: "array", items: { type: "string" } },
      filter: {
        type: "object",
        properties: { name: { type: "string" }, min: { type: "integer" } },
      },
      values: { type: "array", items: { type: "string" } },
    },
  };

  it("coerces numeric/boolean strings, JSON fields, array-wrapped objects, and object-wrapped arrays", () => {
    expect(
      coerceDeferredToolInput(
        {
          count: "42",
          enabled: "true",
          options: '{"limit":"7.5"}',
          ids: '["a","b"]',
          filter: [{ name: "x", min: "3" }],
          values: { values: ["v1", "v2"] },
        },
        schema,
      ),
    ).toEqual({
      count: 42,
      enabled: true,
      options: { limit: 7.5 },
      ids: ["a", "b"],
      filter: { name: "x", min: 3 },
      values: ["v1", "v2"],
    });
    expect(coerceDeferredToolInput("not json", schema)).toBe("not json");
  });

  it("applies repair when resolving DeferredToolCall and preserves the wrapper", () => {
    const demoEntry = {
      metadata: { name: "Demo" },
      aliases: [],
      inputSchema: {
        type: "object",
        properties: {
          count: { type: "integer" },
          tags: { type: "array", items: { type: "string" } },
        },
        required: ["count", "tags"],
      },
    } as unknown as ToolEntry;
    const registry = {
      get: (name: string) => (name === "Demo" ? demoEntry : undefined),
    } as unknown as Pick<ToolRegistry, "get">;
    const search: ToolSearchExecutionContext = {
      mode: "local",
      enabled: true,
      discovered: new Set(),
      catalog: [
        { name: "DeferredToolCall", deferred: false },
        { name: "Demo", deferred: true, description: "Demo tool" },
      ],
    };
    const resolved = resolveDeferredToolCall(
      {
        id: "call_1",
        name: "DeferredToolCall",
        input: { name: "Demo", input: { count: "7", tags: '["a","b"]' } },
      } as never,
      search,
      registry,
    );
    expect(resolved.error).toBeUndefined();
    expect(resolved.call).toMatchObject({
      name: "Demo",
      input: { count: 7, tags: ["a", "b"] },
      modelCallWrapper: "DeferredToolCall",
    });
    expect(toolSearchToolEntry.metadata.name).toBe("ToolSearch");
    expect(deferredToolCallEntry.metadata.name).toBe("DeferredToolCall");
    expect(readToolEntry.metadata.name).toBe("Read");
  });
});
