import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildMcpStdioEnv,
  checkMcpHttpEndpointAllowed,
  MCP_OFFLINE_NPM_ENV,
  MCP_PUBLIC_ENDPOINTS_OVERRIDE_ENV,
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

describe("MCP HTTP endpoint intranet policy", () => {
  it("allows loopback, private, link-local and intranet hostnames", () => {
    for (const url of [
      "http://127.0.0.1:23119/mcp",
      "http://localhost:8000/mcp",
      "http://10.0.0.8:9000/mcp",
      "http://172.16.3.4/mcp",
      "http://192.168.1.10/mcp",
      "http://169.254.10.1/mcp",
      "http://mcp-server:9000/mcp",
      "http://reactor.corp/mcp",
      "http://tools.internal/mcp",
      "http://[::1]:9000/mcp",
      "http://[fd00::1]:9000/mcp",
    ]) {
      expect(checkMcpHttpEndpointAllowed(url, {}), url).toEqual({ allowed: true });
    }
  });

  it("blocks public internet endpoints fast unless explicitly overridden", () => {
    for (const url of [
      "https://api.hyper3d.com/api/mcp",
      "https://api.tripo3d.ai/mcp",
      "https://8.8.8.8/mcp",
      "https://reactor.example.com/mcp",
    ]) {
      const verdict = checkMcpHttpEndpointAllowed(url, {});
      expect(verdict.allowed, url).toBe(false);
    }
    expect(
      checkMcpHttpEndpointAllowed("https://api.hyper3d.com/api/mcp", {
        [MCP_PUBLIC_ENDPOINTS_OVERRIDE_ENV]: "1",
      }),
    ).toEqual({ allowed: true });
  });
});
