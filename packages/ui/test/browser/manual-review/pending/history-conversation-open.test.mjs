import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/manual-review/pending/history-conversation-open.fixture.tsx";

test("history conversation open cache and loading state", { timeout: 120000 }, async () => {
  const server = await createServer({
    root,
    configFile: false,
    plugins: [
      {
        name: "history-conversation-open-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/fixture?")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                req.url,
                `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
              ),
            );
          });
        },
      },
      react(),
      tailwindcss(),
    ],
    resolve: { alias: { "@": join(root, "packages/ui/src") } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch(
      process.env.CHROME_EXECUTABLE_PATH
        ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
        : { channel: "chrome" },
    );
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(`${server.resolvedUrls.local[0]}fixture`);
    await page.waitForFunction(() => Boolean(window.__historyConversationOpenFixture));
    const evidence = await page.evaluate(() => window.__historyConversationOpenFixture.run());
    assert.deepEqual(errors, []);
    assert.equal(evidence.cachePrimed, true);
    assert.equal(evidence.immediateStatus, "connecting");
    assert.equal(evidence.immediateRows, 60);
    assert.equal(evidence.immediateRevision, 1);
    assert.equal(evidence.refreshedRevision, 2);
    assert.deepEqual(evidence.lru, { oldest: false, retained: [true, true, true, true] });
    assert.equal(evidence.expandedCached, false);
    assert.equal(evidence.forgottenBefore, true);
    assert.equal(evidence.forgottenAfter, false);
    assert.equal(evidence.disposedBefore, true);
    assert.equal(evidence.disposedAfter, false);
  } finally {
    await browser?.close();
    await server.close();
  }
});
