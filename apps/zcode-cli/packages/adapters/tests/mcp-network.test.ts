import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildMcpStdioEnv,
  MCP_OFFLINE_NPM_ENV,
  prependRunningNodeDirectory,
} from "../src/mcp/network.js";

describe("MCP stdio environment", () => {
  it("prepends the running Node directory so portable node commands work remotely", () => {
    const originalPath = ["/definitely/missing/bin", "/also/missing/bin"].join(delimiter);

    const env = buildMcpStdioEnv({
      env: {
        PATH: originalPath,
      },
    });

    expect(env.PATH).toBe([dirname(process.execPath), originalPath].join(delimiter));
  });

  it("preserves an existing PATH when another executable node is already available", async () => {
    const root = await mkdtemp(join(tmpdir(), "zcode-mcp-node-path-"));
    const nodePath = join(root, process.platform === "win32" ? "node.exe" : "node");
    try {
      await writeFile(nodePath, "#!/bin/sh\nexit 0\n");
      if (process.platform !== "win32") await chmod(nodePath, 0o755);

      const env = buildMcpStdioEnv({ env: { PATH: root } });

      expect(env.PATH).toBe(root);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("normalizes Windows separators and case before adding the running node directory", () => {
    const env = prependRunningNodeDirectory(
      { Path: "C:\\ZCode\\Node;C:\\Windows\\System32" },
      {
        execPath: "c:/zcode/node/node.exe",
        isExecutable: () => false,
        platform: "win32",
      },
    );

    expect(env).toEqual({ Path: "C:\\ZCode\\Node;C:\\Windows\\System32" });
  });

  it("defaults npm/npx child processes to offline mode for internet-isolated machines", () => {
    const env = buildMcpStdioEnv({ env: { PATH: "/usr/bin" } });

    expect(env.npm_config_offline).toBe("true");
    expect(env.npm_config_prefer_offline).toBe("true");
    expect(env.npm_config_audit).toBe("false");
    expect(env.npm_config_fund).toBe("false");
    expect(env.npm_config_update_notifier).toBe("false");
    expect(env.npm_config_fetch_retries).toBe("0");
    expect(Object.keys(MCP_OFFLINE_NPM_ENV).every((key) => env[key] === MCP_OFFLINE_NPM_ENV[key])).toBe(
      true,
    );
  });

  it("preserves an explicit offline override from the process environment", () => {
    const env = buildMcpStdioEnv({ env: { PATH: "/usr/bin", NPM_CONFIG_OFFLINE: "false" } });

    expect(env["NPM_CONFIG_OFFLINE"]).toBe("false");
    expect(env.npm_config_offline).toBeUndefined();
  });
});
