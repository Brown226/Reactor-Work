// DMG：服务端草稿模型迁移气泡的浏览器验收（docs/specs/draft-model-migration.md「气泡」）。
// 覆盖文案原文、右边缘对齐、视口 8px 间距、长文案换行、关闭按钮与打开菜单即结束。
// Radix Tooltip 会同时渲染一份视障可读副本；断言只取 Popper 里的真实气泡。
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/manual-review/pending/draft-model-guide.fixture.tsx";
const artifacts = join(root, "packages/desktop/.e2e-artifacts/draft-model-guide");
// 首次导航会触发 Vite 依赖扫描与 Tailwind 构建；低配机需要更长时间。
const NAVIGATION_TIMEOUT_MS = 240_000;
let server, browser, origin;

before(async () => {
  await mkdir(artifacts, { recursive: true });
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "draft-model-guide-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (req.url?.startsWith("/fixture?")) {
              res.setHeader("Content-Type", "text/html");
              res.end(
                await vite.transformIndexHtml(
                  req.url,
                  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
                ),
              );
            } else next();
          });
        },
      },
    ],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  origin = server.resolvedUrls.local[0];
  browser = await chromium.launch(
    process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : {},
  );
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// Radix 在真实气泡内额外渲染一份 role="tooltip" 的视障可读副本；断言排除该子树。
const guideOf = (page) =>
  page.locator('[data-testid="chat-model-guide"]:not([role="tooltip"] *)');
const dismissOf = (page) =>
  page.locator('[data-testid="chat-model-guide-dismiss"]:not([role="tooltip"] *)');
const cases = [
  { surface: "desktop", width: 1200, height: 800 },
  { surface: "mobile", width: 390, height: 800 },
];

for (const { surface, width, height } of cases) {
  test(`DMG-01/02 ${surface}：气泡文案与布局`, async () => {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
      await page.goto(`${origin}fixture?theme=light&long=1`, {
        waitUntil: "domcontentloaded",
        timeout: NAVIGATION_TIMEOUT_MS,
      });
      const guide = guideOf(page);
      await guide.waitFor();
      assert.match(await guide.innerText(), /^Draft model switched:/);
      const box = await guide.boundingBox();
      const button = await page.getByTestId("chat-model-select-trigger").boundingBox();
      assert.ok(box && button);
      // 右边缘优先与模型按钮右边缘对齐（允许碰撞处理的 1px 取整误差）。
      assert.ok(Math.abs(box.x + box.width - (button.x + button.width)) <= 4);
      // 气泡与视口至少保持 8px，宽度不超过 28rem。
      assert.ok(box.x >= 8, `left ${box.x}`);
      assert.ok(box.x + box.width <= width - 8, `right ${box.x + box.width}`);
      assert.ok(box.width <= 448, `width ${box.width}`);
      // 长文案在气泡内换行，而不是溢出成单行。
      assert.ok(box.height > 40, `height ${box.height}`);
      assert.equal(await page.getByTestId("guide-shown").innerText(), "1");
    } finally {
      await page.close();
    }
  });

  test(`DMG-03 ${surface}：关闭按钮结束气泡并记录已显示`, async () => {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
      await page.goto(`${origin}fixture?theme=light`, {
        waitUntil: "domcontentloaded",
        timeout: NAVIGATION_TIMEOUT_MS,
      });
      const guide = guideOf(page);
      await guide.waitFor();
      await dismissOf(page).click();
      await guide.waitFor({ state: "hidden" });
      assert.equal(await page.getByTestId("guide-dismissed").innerText(), "1");
    } finally {
      await page.close();
    }
  });

  test(`DMG-04 ${surface}：打开模型菜单即结束气泡`, async () => {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
      await page.goto(`${origin}fixture?theme=light`, {
        waitUntil: "domcontentloaded",
        timeout: NAVIGATION_TIMEOUT_MS,
      });
      const guide = guideOf(page);
      await guide.waitFor();
      await page.getByTestId("chat-model-select-trigger").click();
      await page.getByRole("menu").waitFor();
      await guide.waitFor({ state: "hidden" });
      assert.equal(await page.getByTestId("guide-dismissed").innerText(), "1");
    } finally {
      await page.close();
    }
  });
}
