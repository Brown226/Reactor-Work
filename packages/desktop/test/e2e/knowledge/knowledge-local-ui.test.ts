import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

/**
 * 本地知识库 UI 主链。
 *
 * 需要本机 Python sidecar（打包资产未生成），默认跳过；本地验证时设置：
 *   ZCODE_E2E_KNOWLEDGE=1
 *   ZCODE_KNOWLEDGE_PYTHON_PATH=<python.exe>
 *   ZCODE_KNOWLEDGE_SIDECAR_DIR=<repo>/apps/zcode-cli/packages/knowledge-sidecar/sidecar
 *   ZCODE_E2E_SPEC=./test/e2e/knowledge/knowledge-local-ui.test.ts
 */
const ENABLED = process.env.ZCODE_E2E_KNOWLEDGE === "1";
const API = "/api/knowledge/owned";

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

async function waitForDocumentCount(count: number): Promise<void> {
  await browser.waitUntil(
    async () =>
      await browser.execute((expected) => {
        const root = document.querySelector('[data-testid="knowledge-owned-ui"]');
        return Number(root?.getAttribute("data-document-count") ?? 0) >= expected;
      }, count),
    { timeout: 30_000, timeoutMsg: `知识库文档列表没有ready: ${count}` },
  );
}

async function clickButtonByText(text: string, selector = "button"): Promise<void> {
  const clicked = await browser.execute(
    ({ label, selector }) => {
      const button = [...document.querySelectorAll<HTMLButtonElement>(selector)].find(
        (candidate) => (candidate.textContent ?? "").trim() === label,
      );
      if (!button) return false;
      button.click();
      return true;
    },
    { label: text, selector },
  );
  if (!clicked) throw new Error(`button not found: ${text}`);
}

async function clickTreeDoc(title: string): Promise<void> {
  const clicked = await browser.execute((label) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>("button.ko-tree-label")].find(
      (candidate) => (candidate.textContent ?? "").trim() === label,
    );
    if (!button) return false;
    button.click();
    return true;
  }, title);
  if (!clicked) throw new Error(`tree doc not found: ${title}`);
}

async function fillPrompt(value: string): Promise<void> {
  await $(".ko-modal-backdrop .ko-modal input").waitForDisplayed();
  await browser.execute((next) => {
    const input = document.querySelector<HTMLInputElement>(".ko-modal-backdrop .ko-modal input");
    if (!input) throw new Error("prompt input missing");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, next);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
  await clickButtonByText("确定");
}

describe("本地知识库 UI 主链", function () {
  let baseId = "";
  let syncBaseId = "";
  let syncRoot = "";

  before(async function () {
    if (!ENABLED) this.skip();
    this.timeout(180_000);
    await prepareV4ConversationE2E({ skipProvider: true });

    const auth = await browser.execute(async () => {
      const getAuth = (
        window as typeof window & {
          zcode?: {
            getLocalKnowledgeGatewayAuth?(): Promise<{ url: string; token: string } | null>;
          };
        }
      ).zcode?.getLocalKnowledgeGatewayAuth;
      return getAuth ? await getAuth() : null;
    });
    if (!auth?.url) {
      this.skip();
    }

    // 清理上次失败留下的同名库，再播种两篇手写笔记。
    const existing = await gatewayCall("/bases");
    for (const base of (existing.json?.bases as
      | Array<{ id?: string; name?: string }>
      | undefined) ?? []) {
      if ((base.name === "E2E知识库" || base.name === "E2E同步库") && base.id) {
        await gatewayCall(`/bases/${base.id}`, "DELETE");
      }
    }
    const created = await gatewayCall("/bases", "POST", {
      name: "E2E知识库",
      description: "knowledge e2e",
    });
    baseId = String((created.json?.base as { id?: string } | undefined)?.id ?? "");
    if (!baseId) this.skip();
    // 先建被引用文档，再建包含 wikilink 的文档，确保 doc-graph 能解析出两个节点。
    for (const [title, body] of [
      ["E2E乙", "乙文档正文：海豚计划。"],
      ["E2E甲", "甲文档正文：蓝鲸计划。关联阅读：[[E2E乙]]。"],
    ]) {
      await gatewayCall(`/bases/${baseId}/manual`, "POST", {
        title,
        content: body,
        folderPath: "",
      });
    }

    syncRoot = await mkdtemp(join(tmpdir(), "reactor-kb-e2e-"));
    await writeFile(join(syncRoot, "同步甲.md"), "同步甲正文：蓝鲸计划。", "utf8");
    await writeFile(join(syncRoot, "同步乙.md"), "同步乙正文：海豚计划。", "utf8");
    const createdSync = await gatewayCall("/bases", "POST", {
      name: "E2E同步库",
      description: "knowledge sync e2e",
    });
    syncBaseId = String((createdSync.json?.base as { id?: string } | undefined)?.id ?? "");
    if (syncBaseId) {
      await gatewayCall(`/bases/${syncBaseId}/sync/import`, "POST", { sourcePath: syncRoot });
      await browser.waitUntil(
        async () => {
          const result = await gatewayCall(`/bases/${syncBaseId}/documents`);
          const items = (result.json?.items as unknown[] | undefined) ?? [];
          return items.length >= 2;
        },
        { timeout: 30_000, timeoutMsg: "同步目录文档没有入库" },
      );
    }

    await clickButtonByText("知识库");
    await $(".knowledge-owned-page").waitForDisplayed({ timeout: 30_000 });
  });

  after(async () => {
    if (baseId) await gatewayCall(`/bases/${baseId}`, "DELETE").catch(() => undefined);
    if (syncBaseId) await gatewayCall(`/bases/${syncBaseId}`, "DELETE").catch(() => undefined);
    if (syncRoot) await rm(syncRoot, { recursive: true, force: true }).catch(() => undefined);
    await browser.electron.restoreAllMocks().catch(() => undefined);
    await clearAppData();
  });

  it("打开库、阅读正文、编辑标签、批量操作并查看文档图谱", async function () {
    this.timeout(180_000);
    // 打开播种的库
    const opened = await browser.execute(() => {
      const card = [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
        (candidate.textContent ?? "").includes("E2E知识库"),
      );
      if (!card) return false;
      card.click();
      return true;
    });
    expect(opened).toBe(true);
    await $(".ko-detail").waitForDisplayed({ timeout: 30_000 });
    await waitForDocumentCount(2);

    // 打开第一篇笔记，确认正文来自 sidecar
    await clickTreeDoc("E2E甲.md");
    await $('[data-testid="ko-doc-reader"]').waitForDisplayed({ timeout: 30_000 });
    await browser.waitUntil(async () =>
      (await $('[data-testid="ko-doc-reader"]').getText()).includes("蓝鲸计划"),
    );

    // 右栏添加标签
    await clickButtonByText("＋ 添加标签");
    await fillPrompt("e2e标签");
    await browser.waitUntil(async () => (await $(".ko-rail").getText()).includes("#e2e标签"));

    // 批量选择两篇文档 → 批量打标签
    await browser.execute(() => {
      const button = [
        ...document.querySelectorAll<HTMLButtonElement>(".ko-catalog__head-actions button"),
      ].find((candidate) => (candidate.textContent ?? "").trim() === "选");
      button?.click();
    });
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => document.querySelectorAll(".ko-tree-select").length)) >= 2,
    );
    for (let index = 0; index < 2; index += 1) {
      await browser.execute((current) => {
        document.querySelectorAll<HTMLInputElement>(".ko-tree-select")[current]?.click();
      }, index);
      await browser.waitUntil(async () =>
        (await $(".ko-batch-bar__count").getText()).includes(`已选 ${index + 1} 篇`),
      );
    }
    await clickButtonByText("标签", ".ko-batch-bar button");
    await fillPrompt("批量E2E");
    await browser.waitUntil(async () => {
      const result = await gatewayCall(`/bases/${baseId}/documents`);
      const items = (result.json?.items as Array<{ tags?: string[] }> | undefined) ?? [];
      return items.length === 2 && items.every((doc) => doc.tags?.includes("批量E2E"));
    });

    // 文档链接图谱（2 节点 + 1 条 wikilink）；等待异步索引完成。
    await browser.waitUntil(
      async () => {
        const graph = await gatewayCall(`/bases/${baseId}/doc-graph`);
        return ((graph.json?.edges as unknown[] | undefined) ?? []).length >= 1;
      },
      { timeout: 30_000, timeoutMsg: "wikilink 没有建立文档图谱边" },
    );
    await browser.execute(() => {
      document.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]')?.click();
    });
    await clickButtonByText("图谱");
    await $(".ko-force-graph").waitForDisplayed({ timeout: 30_000 });
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => document.querySelectorAll(".ko-force-graph circle").length)) >=
        2,
    );
  });

  it("同步目录支持批量选择与标签，移动和删除明确禁用", async function () {
    this.timeout(180_000);
    if (!syncBaseId) this.skip();

    await browser.execute(() => {
      document.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]')?.click();
    });
    await clickButtonByText("返回列表");
    await $(".knowledge-owned-page.is-hub").waitForDisplayed({ timeout: 30_000 });
    await browser.waitUntil(
      async () =>
        await browser.execute(() =>
          [...document.querySelectorAll<HTMLButtonElement>("button")].some((candidate) =>
            (candidate.textContent ?? "").includes("E2E同步库"),
          ),
        ),
      { timeout: 30_000, timeoutMsg: "同步知识库卡片没有出现" },
    );

    const opened = await browser.execute(() => {
      const card = [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
        (candidate.textContent ?? "").includes("E2E同步库"),
      );
      if (!card) return false;
      card.click();
      return true;
    });
    expect(opened).toBe(true);
    await $(".ko-detail").waitForDisplayed({ timeout: 30_000 });
    await waitForDocumentCount(2);

    // 文件树先于文档列表 ready 时会短暂显示“尚未入库”；重复点击直到映射完成。
    let openedFile = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      openedFile = await browser.execute(() => {
        const row = [
          ...document.querySelectorAll<HTMLElement>('[data-testid^="workspace-file-tree-row"]'),
        ].find((candidate) => (candidate.textContent ?? "").includes("同步甲.md"));
        if (!row) return false;
        row.click();
        return true;
      });
      await browser.pause(200);
      if (openedFile && (await $('[data-testid="ko-doc-reader"]').isExisting())) break;
    }
    expect(openedFile).toBe(true);
    await $('[data-testid="ko-doc-reader"]').waitForDisplayed({ timeout: 30_000 });

    await browser.execute(() => {
      const button = [
        ...document.querySelectorAll<HTMLButtonElement>(".ko-catalog__head-actions button"),
      ].find((candidate) => (candidate.textContent ?? "").trim() === "选");
      button?.click();
    });
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => document.querySelectorAll(".ko-tree-select").length)) >= 2,
      { timeout: 30_000, timeoutMsg: "同步目录没有显示批量勾选框" },
    );

    const moveDeleteDisabled = await browser.execute(() => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>(".ko-batch-bar button")];
      return ["移动", "删除"].every((label) => {
        const button = buttons.find((candidate) => (candidate.textContent ?? "").trim() === label);
        return Boolean(button?.disabled);
      });
    });
    expect(moveDeleteDisabled).toBe(true);

    for (let index = 0; index < 2; index += 1) {
      await browser.execute((current) => {
        document.querySelectorAll<HTMLInputElement>(".ko-tree-select")[current]?.click();
      }, index);
      await browser.waitUntil(async () =>
        (await $(".ko-batch-bar__count").getText()).includes(`已选 ${index + 1} 篇`),
      );
    }
    await clickButtonByText("标签", ".ko-batch-bar button");
    await fillPrompt("同步批量");
    await browser.waitUntil(async () => {
      const result = await gatewayCall(`/bases/${syncBaseId}/documents`);
      const items = (result.json?.items as Array<{ tags?: string[] }> | undefined) ?? [];
      return items.length >= 2 && items.every((doc) => doc.tags?.includes("同步批量"));
    });
  });
});
