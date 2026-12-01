import {
  clearAppData,
} from "#e2e/helpers/desktop-app";
import {
  clickV4Send,
  getLatestV4CommandAck,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  selectV4TaskById,
  setV4ComposerText,
  startNewV4Draft,
  waitForV4Pane,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";

/**
 * 会话知识库范围 E2E。
 *
 * 需要本地 Python sidecar 与默认 provider 夹具，默认跳过；本地验证时设置：
 *   ZCODE_E2E_KNOWLEDGE=1
 *   ZCODE_KNOWLEDGE_PYTHON_PATH=<python.exe>
 *   ZCODE_KNOWLEDGE_SIDECAR_DIR=<repo>/apps/zcode-cli/packages/knowledge-sidecar/sidecar
 *   ZCODE_E2E_SPEC=./test/e2e/knowledge/knowledge-scope-binding.test.ts
 */
const ENABLED = process.env.ZCODE_E2E_KNOWLEDGE === "1";
const API = "/api/knowledge/owned";
const SCOPE_TRIGGER = '[data-testid="composer-knowledge-scope-trigger"]';
const SCOPE_MODE_TRIGGER = '[data-testid="composer-knowledge-scope-mode-trigger"]';

async function gatewayCall(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  return await browser.execute(
    async ({ api, path, method, body }) => {
      const getAuth = (
        window as typeof window & {
          zcode?: {
            getLocalKnowledgeGatewayAuth?(): Promise<{ url: string; token: string } | null>;
          };
        }
      ).zcode?.getLocalKnowledgeGatewayAuth;
      const auth = getAuth ? await getAuth() : null;
      if (!auth?.url) return { status: 0, json: null };
      const response = await fetch(`${auth.url}${api}${path}`, {
        method,
        headers: {
          "x-zcode-knowledge-token": auth.token,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: response.status,
        json: (await response.json().catch(() => null)) as Record<string, unknown> | null,
      };
    },
    { api: API, path, method, body },
  );
}

async function readScope(): Promise<string[] | null> {
  return await browser.execute((selector) => {
    const trigger = document.querySelector(selector);
    return JSON.parse(trigger?.getAttribute("data-knowledge-scope") ?? "null") as string[] | null;
  }, SCOPE_TRIGGER);
}

async function resetScopeAcks(): Promise<void> {
  await browser.execute(() => {
    (
      window as Window & {
        __zcodeV4CommandAcksE2E?: unknown[];
      }
    ).__zcodeV4CommandAcksE2E = [];
  });
}

async function waitForScopeAck(type: string): Promise<void> {
  await browser.waitUntil(
    async () => {
      const ack = await getLatestV4CommandAck(type);
      return ack?.status === "accepted" || ack?.status === "noop" || ack?.status === "duplicate";
    },
    { timeout: 30_000, timeoutMsg: `${type} 没有成功回执` },
  );
}

async function chooseScopeMode(mode: "inherit" | "specified" | "disabled"): Promise<void> {
  await $(SCOPE_TRIGGER).click();
  await $(SCOPE_MODE_TRIGGER).waitForClickable({ timeout: 15_000 });
  await $(SCOPE_MODE_TRIGGER).click();
  const option = $(`[data-testid="composer-knowledge-scope-mode-${mode}"]`);
  await option.waitForClickable({ timeout: 15_000 });
  await option.click();
}

async function setBaseSelected(kbId: string, selected: boolean): Promise<void> {
  const checkbox = $(`[data-testid="composer-knowledge-scope-option-${kbId}"]`);
  await checkbox.waitForClickable({ timeout: 15_000 });
  const checked = (await checkbox.getAttribute("data-state")) === "checked";
  if (checked !== selected) await checkbox.click();
}

async function closeScopePicker(): Promise<void> {
  if ((await $(SCOPE_TRIGGER).getAttribute("aria-expanded")) === "true") {
    await $(SCOPE_TRIGGER).click();
  }
}

describe("会话知识库范围绑定", function () {
  let baseA = "";
  let baseB = "";

  before(async function () {
    if (!ENABLED) this.skip();
    this.timeout(180_000);
    await prepareV4ConversationE2E();

    const existing = await gatewayCall("/bases");
    for (const base of (existing.json?.bases as Array<{ id?: string; name?: string }> | undefined) ?? []) {
      if ((base.name === "E2E范围甲" || base.name === "E2E范围乙") && base.id) {
        await gatewayCall(`/bases/${base.id}`, "DELETE");
      }
    }
    for (const name of ["E2E范围甲", "E2E范围乙"]) {
      const created = await gatewayCall("/bases", "POST", {
        name,
        description: "knowledge scope e2e",
      });
      const id = String((created.json?.base as { id?: string } | undefined)?.id ?? "");
      if (!id) this.skip();
      if (!baseA) baseA = id;
      else baseB = id;
    }
    await startNewV4Draft();
    await $(SCOPE_TRIGGER).waitForClickable({ timeout: 30_000 });
  });

  after(async () => {
    if (baseA) await gatewayCall(`/bases/${baseA}`, "DELETE").catch(() => undefined);
    if (baseB) await gatewayCall(`/bases/${baseB}`, "DELETE").catch(() => undefined);
    await browser.electron.restoreAllMocks().catch(() => undefined);
    await clearAppData();
  });

  it("草稿绑定随任务创建，运行中可切库、禁用、继承并在任务切换后还原", async function () {
    this.timeout(180_000);

    await resetScopeAcks();
    await chooseScopeMode("specified");
    await setBaseSelected(baseA, true);
    await setBaseSelected(baseB, false);
    await closeScopePicker();
    await waitForScopeAck("createSession");
    expect(await readScope()).toEqual([baseA]);

    const prompt = "E2E_KNOWLEDGE_SCOPE_BINDING";
    await setV4ComposerText(prompt);
    await clickV4Send();
    await waitForV4UserMessageContaining(prompt);
    const sessionId = (await getV4PaneSnapshot()).sessionId;
    expect(sessionId).toBeTruthy();

    await resetScopeAcks();
    await chooseScopeMode("specified");
    await setBaseSelected(baseA, false);
    await setBaseSelected(baseB, true);
    await closeScopePicker();
    await waitForScopeAck("setSessionKnowledgeScope");
    expect(await readScope()).toEqual([baseB]);

    await resetScopeAcks();
    await chooseScopeMode("disabled");
    await closeScopePicker();
    await waitForScopeAck("setSessionKnowledgeScope");
    expect(await readScope()).toEqual([]);

    await resetScopeAcks();
    await chooseScopeMode("inherit");
    await closeScopePicker();
    await waitForScopeAck("setSessionKnowledgeScope");
    expect(await readScope()).toBeNull();

    // 切走再回来必须从会话快照还原，而不是依赖 renderer 草稿缓存。
    await chooseScopeMode("specified");
    await setBaseSelected(baseA, true);
    await setBaseSelected(baseB, false);
    await closeScopePicker();
    await waitForScopeAck("setSessionKnowledgeScope");
    await startNewV4Draft();
    await selectV4TaskById(sessionId!);
    await waitForV4Pane((snapshot) => snapshot.sessionId === sessionId, "没有回到范围绑定任务", 30_000);
    await browser.waitUntil(async () => (await readScope())?.[0] === baseA, {
      timeout: 30_000,
      timeoutMsg: "任务切换后知识库范围没有从会话快照还原",
    });
  });
});
