import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpPort, McpServerConfig, McpServerStatus } from "@zcode/contracts";
import { ZCODE_PLUGIN_ID_ENV_KEY } from "@zcode/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpConnectionPool } from "../src/mcp/pool.js";

const originalBaseDir = process.env.ZCODE_DATA_BASE_DIR;
const tempDirs: string[] = [];

afterEach(() => {
  if (originalBaseDir === undefined) delete process.env.ZCODE_DATA_BASE_DIR;
  else process.env.ZCODE_DATA_BASE_DIR = originalBaseDir;
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function stdio(pluginId?: string): McpServerConfig {
  return {
    type: "stdio",
    command: "node",
    ...(pluginId ? { env: { [ZCODE_PLUGIN_ID_ENV_KEY]: pluginId } } : {}),
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

describe("MCP pool background prewarm", () => {
  it("池层在 eager 就绪后即返回，Office 后台逐个串行预热且不占满核心启动", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcp-pool-prewarm-"));
    tempDirs.push(tmp);
    process.env.ZCODE_DATA_BASE_DIR = tmp;

    const officeGates: Record<string, PromiseWithResolvers<void>> = {
      documents: Promise.withResolvers<void>(),
      pdf: Promise.withResolvers<void>(),
      spreadsheets: Promise.withResolvers<void>(),
      presentations: Promise.withResolvers<void>(),
    };
    const officeStartOrder: string[] = [];
    let activeOffice = 0;
    let maxActiveOffice = 0;

    const pool = createMcpConnectionPool({
      createAdapter: ({ serverName }): McpPort => {
        let state: McpServerStatus = {
          status: "connecting",
          transport: "stdio",
          toolCount: 0,
          updatedAt: new Date().toISOString(),
        };
        const isOffice = serverName in officeGates;
        return {
          connectServer: vi.fn(async () => {
            if (isOffice) {
              officeStartOrder.push(serverName);
              activeOffice += 1;
              maxActiveOffice = Math.max(maxActiveOffice, activeOffice);
              await officeGates[serverName]!.promise;
              activeOffice -= 1;
            }
            state = { ...state, status: "connected", toolCount: 2 };
            return state;
          }),
          disconnectServer: vi.fn(async () => state),
          listTools: vi.fn(async () =>
            state.status === "connected"
              ? [
                  {
                    name: `${serverName}_tool`,
                    description: "fixture",
                    inputSchema: { type: "object" },
                  } as never,
                ]
              : [],
          ),
          status: vi.fn(async () => ({ [serverName]: state })),
          close: vi.fn(async () => undefined),
        } as unknown as McpPort;
      },
    });

    const lease = pool.acquireLease({ sessionId: "s1" });
    const snapshotPromise = lease.connectConfiguredServers({
      documents: stdio("documents@zcode-plugins-official"),
      core_fs: stdio(),
      pdf: stdio("pdf@zcode-plugins-official"),
      spreadsheets: stdio("spreadsheets@zcode-plugins-official"),
      presentations: stdio("presentations@zcode-plugins-official"),
    });

    // 不等任何 Office 完成，eager 就绪后必须已返回快照
    const snapshot = await snapshotPromise;
    expect(snapshot.statuses.core_fs?.status).toBe("connected");
    for (const name of ["documents", "pdf", "spreadsheets", "presentations"]) {
      expect(snapshot.statuses[name]?.status).toBe("connecting");
    }

    await flush();
    expect(officeStartOrder).toEqual(["documents"]);
    expect(maxActiveOffice).toBe(1);

    officeGates.documents!.resolve();
    await flush();
    expect(officeStartOrder).toEqual(["documents", "pdf"]);
    expect(maxActiveOffice).toBe(1);

    officeGates.pdf!.resolve();
    officeGates.spreadsheets!.resolve();
    officeGates.presentations!.resolve();
    await flush();
    expect(maxActiveOffice).toBe(1);
    expect(officeStartOrder).toEqual(["documents", "pdf", "spreadsheets", "presentations"]);
    const tools = await lease.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "core_fs_tool",
      "documents_tool",
      "pdf_tool",
      "presentations_tool",
      "spreadsheets_tool",
    ]);

    await lease.close();
    await pool.close();
  });

  it("deferLazyServers 时三个重型本地插件不随会话启动，startLazyServers 后才连接", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcp-pool-lazy-"));
    tempDirs.push(tmp);
    process.env.ZCODE_DATA_BASE_DIR = tmp;

    const started: string[] = [];
    const pool = createMcpConnectionPool({
      createAdapter: ({ serverName }): McpPort => {
        let state: McpServerStatus = {
          status: "connecting",
          transport: "stdio",
          toolCount: 0,
          updatedAt: new Date().toISOString(),
        };
        return {
          connectServer: vi.fn(async () => {
            started.push(serverName);
            state = { ...state, status: "connected", toolCount: 1 };
            return state;
          }),
          disconnectServer: vi.fn(async () => state),
          listTools: vi.fn(async () =>
            state.status === "connected"
              ? [
                  {
                    name: `${serverName}_tool`,
                    description: "fixture",
                    inputSchema: { type: "object" },
                  } as never,
                ]
              : [],
          ),
          status: vi.fn(async () => ({ [serverName]: state })),
          close: vi.fn(async () => undefined),
        } as unknown as McpPort;
      },
    });

    const lease = pool.acquireLease({ sessionId: "s-lazy" });
    const snapshot = await lease.connectConfiguredServers(
      {
        "plugin:file-tools:file-tools": stdio("file-tools@zcode-plugins-official"),
        "plugin:ocr-tools:ocr-tools": stdio("ocr-tools@zcode-plugins-official"),
        "plugin:dwg-tools:dwg-tools": stdio("dwg-tools@zcode-plugins-official"),
        core_fs: stdio(),
      },
      { deferLazyServers: true },
    );
    expect(snapshot.statuses.core_fs?.status).toBe("connected");
    expect(started).toEqual(["core_fs"]);

    await lease.startLazyServers?.();
    await flush();
    expect(started.sort()).toEqual([
      "core_fs",
      "plugin:dwg-tools:dwg-tools",
      "plugin:file-tools:file-tools",
      "plugin:ocr-tools:ocr-tools",
    ]);

    await lease.close();
    await pool.close();
  });
});
