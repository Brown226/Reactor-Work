export const mcpRuntimeModule = {
  id: "mcp-runtime",
  // 本地没有上游的 plugin-discovery 模块（本地对应 agent-plugin-discovery），
  // 且 session.ts 实际只依赖 @zcode/contracts 与 core/mcp/index.js，故不声明它。
  requires: ["zcode-cli", "shared", "live-config-watch", "plugin-host-queries"],
  provides: ["mcp-runtime"],
  publicEntrypoints: ["contract.ts", "session.ts"],
} as const;
