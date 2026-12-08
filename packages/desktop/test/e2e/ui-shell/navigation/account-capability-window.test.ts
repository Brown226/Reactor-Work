import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_LOGIN_TRIGGER,
  TID_SIDE_PANE_TOGGLE,
  TID_TERMINAL_TOGGLE,
} from "@zcode/shared/test-ids";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

/**
 * 统一窗口按账号能力投影（界面档位已删除）。
 *
 * 能力由服务端 `developmentAllowed` 决定，本用例通过 E2E store 桥直接写入：
 * - 开发者账号：插件预览、Git 分支、终端与命令详情可见；
 * - 办公账号：插件预览、审查卡、办公推荐可见，终端/Git/命令详情隐藏；
 * - 两种账号都没有界面档位切换入口。
 *
 * 只操作应用 UI，不发送模型请求。
 */
describe("账号能力与统一窗口", () => {
  before(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
    await setDevelopmentAllowed(true);
  });

  after(async () => {
    await clearAppData();
  });

  it("CAP-01 开发者账号：办公内容与开发入口同时可见，无档位切换", async () => {
    expect(await $("[data-workspace-plugin-preview]").isExisting()).toBe(true);
    expect(await $(`[data-testid="${TID_TERMINAL_TOGGLE}"]`).isExisting()).toBe(true);
    expect(await $(`[data-testid="${TID_SIDE_PANE_TOGGLE}"]`).isExisting()).toBe(true);
    // 审查卡与办公推荐对所有账号可见。
    expect(await hasVisibleText("文件审查")).toBe(true);
    // 档位切换已删除：账户菜单与设置页都不再出现「界面模式」。
    await clickTestIdByDom(TID_LOGIN_TRIGGER);
    await browser.waitUntil(async () => (await $('[role="menu"]').isExisting()));
    expect(await hasVisibleText("界面模式")).toBe(false);
    await browser.keys("Escape");
    expect(await browser.execute(() => localStorage.getItem("zcode-interface-mode"))).toBe(null);
  });

  it("CAP-02 办公账号：开发面板隐藏，办公内容保留", async () => {
    await setDevelopmentAllowed(false);
    await browser.waitUntil(
      async () => !(await $(`[data-testid="${TID_TERMINAL_TOGGLE}"]`).isExisting()),
      { timeout: 10000, timeoutMsg: "办公账号不应渲染终端入口" },
    );
    expect(await $(`[data-testid="${TID_TERMINAL_TOGGLE}"]`).isExisting()).toBe(false);
    expect(await $("[data-workspace-plugin-preview]").isExisting()).toBe(true);
    expect(await hasVisibleText("文件审查")).toBe(true);
    await clickTestIdByDom(TID_SIDE_PANE_TOGGLE);
    await $('[data-side-pane-open-tab-item="browser"]').waitForDisplayed();
    expect(await $('[data-side-pane-open-tab-item="terminal"]').isExisting()).toBe(false);
    expect(await $('[data-side-pane-open-tab-item="review"]').isExisting()).toBe(false);
    const artifactDir = join(process.cwd(), ".e2e-artifacts", "account-capability");
    await mkdir(artifactDir, { recursive: true });
    await browser.saveScreenshot(join(artifactDir, "office-account.png"));
  });

  it("CAP-03 切回开发者账号：开发面板恢复", async () => {
    await setDevelopmentAllowed(true);
    await $(`[data-testid="${TID_TERMINAL_TOGGLE}"]`).waitForExist({ timeout: 10000 });
    expect(await $("[data-workspace-plugin-preview]").isExisting()).toBe(true);
    expect(await hasVisibleText("文件审查")).toBe(true);
  });

  async function setDevelopmentAllowed(allowed: boolean) {
    await browser.waitUntil(async () =>
      browser.execute((value) => {
        const store = (window as Window & { __zCodeStoreE2E?: { getState(): unknown } })
          .__zCodeStoreE2E;
        const state = store?.getState() as
          | { applyServerDevelopmentAllowed?: (next: unknown) => void }
          | undefined;
        const apply = state?.applyServerDevelopmentAllowed;
        if (!apply) return false;
        apply(value);
        return true;
      }, allowed),
    );
  }

  async function hasVisibleText(text: string) {
    return browser.execute(
      (label) =>
        [...document.querySelectorAll<HTMLElement>("body *")].some(
          (item) => item.getBoundingClientRect().width > 0 && item.textContent?.trim() === label,
        ),
      text,
    );
  }
});
