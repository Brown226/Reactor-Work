import assert from "node:assert/strict";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const fixturePath = join(
  root,
  "packages/ui/test/browser/manual-review/pending/knowledge-settings.fixture.tsx",
);
const artifacts = join(root, "packages/desktop/.e2e-artifacts/knowledge-settings");
const bundleDir = join(artifacts, "bundle");
let server, browser, origin;

before(async () => {
  await mkdir(bundleDir, { recursive: true });
  await build({
    root,
    configFile: false,
    logLevel: "info",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
    },
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    build: {
      outDir: bundleDir,
      emptyOutDir: true,
      mode: "production",
      minify: false,
      cssCodeSplit: false,
      lib: {
        entry: fixturePath,
        formats: ["es"],
        fileName: "fixture",
        cssFileName: "fixture",
      },
      rollupOptions: { output: { codeSplitting: false } },
    },
  });
  const files = await readdir(bundleDir);
  const scriptName = files.find((file) => file.endsWith(".js"));
  const styleName = files.find((file) => file.endsWith(".css"));
  assert.ok(scriptName, "fixture bundle should contain JavaScript");
  const html = `<!doctype html><html><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />${
    styleName ? `<link rel="stylesheet" href="/${styleName}" />` : ""
  }</head><body><div id="root"></div><script type="module" src="/${scriptName}"></script></body></html>`;
  server = createHttpServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (pathname === "/fixture") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(html);
        return;
      }
      if (pathname === "/favicon.ico") {
        res.statusCode = 204;
        res.end();
        return;
      }
      const fileName = pathname.slice(1);
      if (!files.includes(fileName)) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader(
        "Content-Type",
        fileName.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
      );
      res.end(await readFile(join(bundleDir, fileName)));
    } catch (error) {
      res.statusCode = 500;
      res.end(String(error));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch(
    process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : { channel: "chrome" },
  );
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

for (const [width, locale, theme] of [
  [1200, "zh-CN", "dark"],
  [390, "en-US", "light"],
]) {
  test(`knowledge settings ${width}/${locale}/${theme}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.route("http://127.0.0.1:4319/api/knowledge/owned/bases", (route) =>
        route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            bases: [
              { id: "builtin", name: "Reactor 用户指南" },
              { id: "engineering", name: "Engineering Handbook" },
            ],
          }),
        }),
      );
      let saves = 0;
      await page.route("http://127.0.0.1:4319/api/knowledge/owned/settings", (route) => {
        if (route.request().method() === "PUT") saves += 1;
        return route.fulfill({
          contentType: "application/json",
          body:
            route.request().method() === "PUT"
              ? (route.request().postData() ?? "{}")
              : JSON.stringify({ agentKbIds: [] }),
        });
      });
      await page.route("http://127.0.0.1:4319/api/knowledge/owned/models", (route) =>
        route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ embeddingCount: 0, rerankCount: 0, source: "env" }),
        }),
      );
      await page.route("http://127.0.0.1:4319/healthz", (route) =>
        route.fulfill({ status: 200, body: "ok" }),
      );
      await page.goto(`${origin}/fixture?${new URLSearchParams({ locale, theme })}`, {
        waitUntil: "domcontentloaded",
      });
      await page.getByText("Reactor 用户指南", { exact: true }).waitFor();
      const countsText = locale === "zh-CN" ? "0 向量 / 0 重排" : "0 embedding / 0 rerank";
      assert.equal(await page.getByText(countsText, { exact: true }).count(), 0);
      const details = page.getByRole("button", {
        name: locale === "zh-CN" ? "运行详情" : "Runtime details",
        exact: true,
      });
      await details.click();
      const counts = page.getByText(countsText, { exact: true });
      await counts.waitFor();
      await page.waitForFunction(() => {
        const content = document.querySelector(
          '[data-slot="collapsible-content"][data-state="open"]',
        );
        return content && content.getBoundingClientRect().height > 0;
      });
      const detailsGeometry = await counts.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const valueColumn = element.closest(".grid")?.lastElementChild;
        const valueStyle = valueColumn ? getComputedStyle(valueColumn) : null;
        return {
          textWidth: rect.width,
          rightColumnWidth: valueColumn?.getBoundingClientRect().width,
          valueColumnLeft: valueColumn?.getBoundingClientRect().left,
          valueColumnScrollWidth: valueColumn?.scrollWidth,
          valueColumnClientWidth: valueColumn?.clientWidth,
          valueColumnWhiteSpace: valueStyle?.whiteSpace,
        };
      });
      assert.ok(
        detailsGeometry.rightColumnWidth > 100 &&
          (detailsGeometry.valueColumnScrollWidth ?? 0) <=
            (detailsGeometry.valueColumnClientWidth ?? 0) + 1,
        "详情值应占满右侧值列，不再逐字换行",
      );
      await page.screenshot({
        path: join(artifacts, `${width}-${theme}-details.png`),
        fullPage: true,
      });
      await details.click();
      const boxes = page.getByRole("checkbox");
      assert.equal(await boxes.count(), 2);
      await boxes.nth(1).click();
      await page.waitForFunction(() => !document.querySelector('[data-slot="checkbox"][disabled]'));
      assert.equal(saves, 1);
      await boxes.nth(0).click();
      await page.waitForFunction(() => !document.querySelector('[data-slot="checkbox"][disabled]'));
      assert.equal(saves, 1, "最后一个知识库不能被取消");
      await page
        .getByText(
          locale === "zh-CN"
            ? "至少保留一个知识库；全部勾选表示不限制。"
            : "Keep at least one knowledge base selected; selecting all means no restriction.",
          { exact: true },
        )
        .waitFor();
      await page.screenshot({ path: join(artifacts, `${width}-${theme}.png`), fullPage: true });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}
