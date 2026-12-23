import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ dataRoot: "" }));
vi.mock("@zcode/services/node", () => ({
  getZCodeDataRootDir: () => mocks.dataRoot,
}));

import { buildDataScopeEnv, resetDesktopDataScopeCache } from "../src/main/desktopDataScope.js";

describe("buildDataScopeEnv 数据作用域注入", () => {
  afterEach(() => {
    resetDesktopDataScopeCache();
  });

  it("未显式注入 env 时按 marker 生成 ZCODE_DATA_SCOPE；显式 env 优先", () => {
    const dir = mkdtempSync(join(tmpdir(), "reactor-data-scope-env-"));
    try {
      mocks.dataRoot = dir;
      writeFileSync(
        join(dir, "data-scope.json"),
        JSON.stringify({ scope: "tiankd", uid: "tiankd" }),
        "utf8",
      );
      resetDesktopDataScopeCache();
      expect(buildDataScopeEnv({})).toEqual({ ZCODE_DATA_SCOPE: "tiankd" });
      resetDesktopDataScopeCache();
      expect(buildDataScopeEnv({ ZCODE_DATA_SCOPE: "local" })).toEqual({
        ZCODE_DATA_SCOPE: "local",
      });
    } finally {
      resetDesktopDataScopeCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // 回归门禁：2c0fc9dd5 上游同步曾把下面两行 ...buildDataScopeEnv() 静默删丢，
  // 导致 Host 用 scoped tasks-index、CLI 却读写全局 db.sqlite。禁止再次只删接线不留测试失败。
  it("fork Host 与 cron scheduler 时必须注入 buildDataScopeEnv()", () => {
    const hostSrc = readFileSync(join(__dirname, "../src/main/desktopHostProcess.ts"), "utf8");
    const hostIdx = hostSrc.indexOf("...buildHostProcessEnv(dependencies.hostProcessLocalEnv),");
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(hostSrc.slice(hostIdx, hostIdx + 500)).toContain("...buildDataScopeEnv(),");

    const schedulerSrc = readFileSync(
      join(__dirname, "../src/main/desktopCronScheduler.ts"),
      "utf8",
    );
    const schedulerIdx = schedulerSrc.indexOf("...buildHostProcessEnv(deps.hostProcessLocalEnv),");
    expect(schedulerIdx).toBeGreaterThanOrEqual(0);
    expect(schedulerSrc.slice(schedulerIdx, schedulerIdx + 300)).toContain(
      "...buildDataScopeEnv(),",
    );
  });
});
