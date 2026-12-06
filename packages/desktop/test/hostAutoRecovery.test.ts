import { describe, expect, it } from "vitest";
import {
  HOST_AUTO_RECOVERY_WINDOW_MS,
  shouldAutoRecoverHost,
} from "#src/main/desktopHostProcess";

const base = {
  disposing: false,
  windowDestroyed: false,
  now: 1_000_000,
  lastRecoveryAt: undefined as number | undefined,
};

describe("shouldAutoRecoverHost", () => {
  it("首次异常退出触发恢复", () => {
    expect(shouldAutoRecoverHost(base)).toBe(true);
  });

  it("主动 dispose 不触发恢复（退出/关窗/reload 换 host 属于有意生命周期）", () => {
    expect(shouldAutoRecoverHost({ ...base, disposing: true })).toBe(false);
  });

  it("窗口已销毁不触发恢复", () => {
    expect(shouldAutoRecoverHost({ ...base, windowDestroyed: true })).toBe(false);
  });

  it("窗口期内重复崩溃被节流", () => {
    expect(
      shouldAutoRecoverHost({
        ...base,
        lastRecoveryAt: base.now - (HOST_AUTO_RECOVERY_WINDOW_MS - 1),
      }),
    ).toBe(false);
  });

  it("窗口期外允许再次恢复", () => {
    expect(
      shouldAutoRecoverHost({
        ...base,
        lastRecoveryAt: base.now - HOST_AUTO_RECOVERY_WINDOW_MS,
      }),
    ).toBe(true);
  });
});
