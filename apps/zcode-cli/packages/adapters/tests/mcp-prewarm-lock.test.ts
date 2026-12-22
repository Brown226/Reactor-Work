import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withMcpPrewarmLock } from "../src/mcp/index.js";

describe("MCP 后台预热跨进程锁", () => {
  it("并发任务按 key 串行执行，释放后下一个任务可继续", async () => {
    const lockRoot = await mkdtemp(join(tmpdir(), "mcp-prewarm-lock-"));
    try {
      let active = 0;
      let maxActive = 0;
      const run = () =>
        withMcpPrewarmLock(
          "office-plugins",
          async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise((resolve) => setTimeout(resolve, 30));
            active -= 1;
          },
          { lockRoot, pollMs: 5 },
        );
      await Promise.all([run(), run(), run()]);
      expect(maxActive).toBe(1);
    } finally {
      await rm(lockRoot, { recursive: true, force: true });
    }
  });

  it("陈旧锁可被回收，不永久阻塞后续预热", async () => {
    const lockRoot = await mkdtemp(join(tmpdir(), "mcp-prewarm-stale-"));
    try {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(lockRoot, "office-plugins.lock"), { recursive: true });
      let ran = false;
      await withMcpPrewarmLock(
        "office-plugins",
        async () => {
          ran = true;
        },
        { lockRoot, pollMs: 5, staleMs: 0 },
      );
      expect(ran).toBe(true);
    } finally {
      await rm(lockRoot, { recursive: true, force: true });
    }
  });
});
