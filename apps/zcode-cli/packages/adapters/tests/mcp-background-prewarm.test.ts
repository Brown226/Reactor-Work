import { describe, expect, it } from "vitest";
import type { McpServerConfig } from "@zcode/contracts";
import { ZCODE_PLUGIN_ID_ENV_KEY } from "@zcode/shared";
import { partitionMcpServerEntriesForStartup } from "../src/mcp/index.js";

function stdio(pluginId?: string): McpServerConfig {
  return {
    type: "stdio",
    command: "node",
    ...(pluginId ? { env: { [ZCODE_PLUGIN_ID_ENV_KEY]: pluginId } } : {}),
  };
}

describe("MCP startup ordering", () => {
  it("keeps core/user servers eager and defers bundled office plugin hosts", () => {
    const entry = (name: string, config: McpServerConfig) => [name, config] as const;
    const result = partitionMcpServerEntriesForStartup([
      entry("documents", stdio("documents@zcode-plugins-official")),
      entry("node_repl", stdio()),
      entry("pdf", stdio("pdf@zcode-plugins-official")),
      entry("custom", stdio("custom@third-party")),
      entry("remote", { type: "http", url: "http://127.0.0.1:9000/mcp" }),
      entry("presentations", stdio("presentations@zcode-plugins-official")),
      entry("spreadsheets", stdio("spreadsheets@zcode-plugins-official")),
    ]);

    expect(result.eager.map(([name]) => name)).toEqual(["node_repl", "custom", "remote"]);
    expect(result.background.map(([name]) => name)).toEqual([
      "documents",
      "pdf",
      "presentations",
      "spreadsheets",
    ]);
  });
});