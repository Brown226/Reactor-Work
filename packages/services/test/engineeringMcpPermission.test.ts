import { describe, expect, it } from "vitest";

import { invokeEngineeringTool } from "../src/engineering/agent-tools.js";
import type { EngineeringExecutor } from "../src/engineering/executor/engineering-executor.js";

/**
 * 权限层与 MCP elicitation 的接缝：拒绝时要能被上层识别成「等人确认」，
 * 用户确认后带 `approved` 重跑要真的放行到执行器。
 */

/** 只记录是否被调用，避免测试真的去起 Python。 */
function stubExecutor(): { executor: EngineeringExecutor; calls: string[] } {
  const calls: string[] = [];
  const executor = {
    run: async () => {
      calls.push("run");
      return { ok: true, stdout: "stub" };
    },
    searchFunctions: async () => {
      calls.push("search");
      return { ok: true, content: "stub" };
    },
  } as unknown as EngineeringExecutor;
  return { executor, calls };
}

describe("工程工具权限", () => {
  it("auto 模式下危险工具返回 needsConfirmation，而不是普通失败", async () => {
    const { executor, calls } = stubExecutor();
    const result = await invokeEngineeringTool(
      { name: "run_engineering_script", args: { server: "autocad", code: "print(1)" } },
      { executor, mode: "auto" },
    );

    expect(result.ok).toBe(false);
    expect(result.needsConfirmation).toBe(true);
    expect(result.dangerLevel).toBe("danger");
    expect(result.content).toContain("需要确认");
    expect(calls).toEqual([]);
  });

  it("用户确认后带 approved 重跑会放行到执行器", async () => {
    const { executor, calls } = stubExecutor();
    const result = await invokeEngineeringTool(
      { name: "run_engineering_script", args: { server: "autocad", code: "print(1)" } },
      { executor, mode: "auto", approved: true },
    );

    expect(result.ok).toBe(true);
    expect(result.content).toBe("stub");
    expect(calls).toEqual(["run"]);
  });

  it("safe 工具不需要确认", async () => {
    const { executor } = stubExecutor();
    const result = await invokeEngineeringTool(
      { name: "search_engineering_functions", args: { server: "autocad", action: "GetType" } },
      { executor, mode: "auto" },
    );

    expect(result.needsConfirmation).toBeUndefined();
  });
});
