import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_KNOWLEDGE_LOCAL_MODELS_TOGGLE,
  TID_SETTINGS_KNOWLEDGE_MODEL_PROBE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@zcode/shared/test-ids";
import { DEFAULT_WORKSPACE, clickTestIdByDom, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";

const OPEN_KEY = "zcode.settings.knowledge.localModelsOpen.v1";
const toggle = () => $(`[data-testid="${TID_SETTINGS_KNOWLEDGE_LOCAL_MODELS_TOGGLE}"]`);

async function openKnowledgeSettings() {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "knowledge"));
}

describe("知识库设置页布局", () => {
  it("本地模型首次展开，折叠后离开再回来仍折叠", async function () {
    this.timeout(90_000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
    await browser.execute((key) => window.localStorage.removeItem(key), OPEN_KEY);
    await browser.refresh();
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
    await openKnowledgeSettings();

    const trigger = await toggle();
    await trigger.waitForDisplayed();
    expect(await trigger.getAttribute("aria-expanded")).toBe("true");

    await trigger.click();
    expect(await trigger.getAttribute("aria-expanded")).toBe("false");

    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
    await openKnowledgeSettings();
    expect(await (await toggle()).getAttribute("aria-expanded")).toBe("false");
  });

  it("向量和重排序各有一个测试连接按钮", async function () {
    this.timeout(90_000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
    await openKnowledgeSettings();
    const probes = await $$(`[data-testid="${TID_SETTINGS_KNOWLEDGE_MODEL_PROBE}"]`);
    expect(probes.length).toBe(2);
  });
});
