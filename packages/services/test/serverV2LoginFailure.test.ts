/**
 * 浏览器授权登录的失败收敛行为。
 *
 * 背景（真实故障）：用户把「服务端地址」填成了管理台前端地址（`http://localhost:5192`），
 * 点登录后浏览器打开一个 404 页面，回环回调永远不会到来。旧实现在打开浏览器之后
 * 干等 5 分钟，期间输入框 `disabled`、按钮一直转圈、没有任何取消入口——用户既不能
 * 改地址也不能重试，只能杀进程。
 *
 * 这里钉住三条修复：
 * 1. 打开浏览器之前先探测服务端；地址不可用/不是本产品 → 立刻失败，不打开浏览器。
 * 2. 探测失败的错误信息要能指导用户（说明地址有问题，而不是一句超时）。
 * 3. 取消信号能让进行中的等待立刻结束。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { loginServerV2WithLoopback, ServerV2OAuthError } from "../src/reactor-server/serverV2Auth.js";

/** 构造一个只响应 OAuth 元数据探测的 fetch。 */
function fetchWithMetadata(status: number, issuer?: string): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/.well-known/oauth-authorization-server")) {
      if (status !== 200) {
        return new Response("not found", { status });
      }
      // 缺省 issuer 就回显探测地址本身，模拟「地址正确」的正常情形。
      const body = JSON.stringify({ issuer: issuer ?? new URL(url).origin });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

/** 断言 promise 以指定 code 的 ServerV2OAuthError 拒绝。 */
async function expectOAuthError(promise: Promise<unknown>, code: string): Promise<ServerV2OAuthError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ServerV2OAuthError, `期望 ServerV2OAuthError，实际 ${String(error)}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`期望抛出 ${code}，但 promise 正常返回了`);
}

test("地址不是 Reactor 服务端时立刻失败，且不打开浏览器", async () => {
  let opened = 0;
  // 模拟「填成管理台前端地址」：能连上，但没有 OAuth 元数据端点。
  const error = await expectOAuthError(
    loginServerV2WithLoopback({
      serverUrl: "http://localhost:5192",
      openExternal: () => {
        opened += 1;
      },
      fetchImpl: fetchWithMetadata(404),
    }),
    "not_reactor_server",
  );

  assert.equal(opened, 0, "探测失败时不应打开浏览器");
  // 错误信息必须指出是地址问题，不能只说"超时"。
  assert.match(error.message, /不是 Reactor 服务端/);
  assert.match(error.message, /localhost:5192/);
});

test("服务端连不上时立刻失败，且不打开浏览器", async () => {
  let opened = 0;
  const failingFetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;

  const error = await expectOAuthError(
    loginServerV2WithLoopback({
      serverUrl: "http://127.0.0.1:1",
      openExternal: () => {
        opened += 1;
      },
      fetchImpl: failingFetch,
    }),
    "server_unreachable",
  );

  assert.equal(opened, 0, "连不上时不应打开浏览器");
  assert.match(error.message, /无法连接服务端/);
});

test("地址是前端代理时被识别：元数据 200 但 issuer 指向别的地址", async () => {
  let opened = 0;
  // 真实场景：管理台 Vite dev server 会把 /.well-known 代理到后端，
  // 于是探测能拿到 200 和一份合法元数据——但浏览器打开的是前端地址上的
  // 授权页，回调不会来。必须靠 issuer 比对识别。
  const error = await expectOAuthError(
    loginServerV2WithLoopback({
      serverUrl: "http://localhost:5192",
      openExternal: () => {
        opened += 1;
      },
      fetchImpl: fetchWithMetadata(200, "http://127.0.0.1:8800"),
    }),
    "server_url_mismatch",
  );

  assert.equal(opened, 0, "地址不一致时不应打开浏览器");
  assert.match(error.message, /localhost:5192/);
  assert.match(error.message, /127\.0\.0\.1:8800/);
});

test("元数据不是合法 JSON（SPA 回落成 HTML）时按不是 Reactor 服务端处理", async () => {
  const htmlFetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/.well-known/oauth-authorization-server")) {
      return new Response("<!doctype html><html></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  await expectOAuthError(
    loginServerV2WithLoopback({
      serverUrl: "http://localhost:5192",
      openExternal: () => undefined,
      fetchImpl: htmlFetch,
    }),
    "not_reactor_server",
  );
});

test("探测通过后才打开浏览器并等待回调", async () => {
  let openedWith: string | null = null;
  const controller = new AbortController();

  const pending = loginServerV2WithLoopback({
    serverUrl: "http://127.0.0.1:8800",
    openExternal: (url) => {
      openedWith = url;
      // 打开后立刻取消，模拟用户点「取消」——避免测试真的等回调超时。
      queueMicrotask(() => controller.abort());
    },
    fetchImpl: fetchWithMetadata(200),
    signal: controller.signal,
  });

  await expectOAuthError(pending, "aborted");
  assert.ok(openedWith !== null, "探测通过后应打开浏览器");
  assert.match(String(openedWith), /\/oauth\/authorize\?/);
});

test("取消信号让等待立刻结束，不用等超时", async () => {
  const controller = new AbortController();
  const started = Date.now();

  const pending = loginServerV2WithLoopback({
    serverUrl: "http://127.0.0.1:8800",
    openExternal: () => {
      // 模拟用户始终不完成授权，只点取消。
      setTimeout(() => controller.abort(), 30);
    },
    fetchImpl: fetchWithMetadata(200),
    signal: controller.signal,
    // 故意给一个很长的超时：能提前结束只可能是因为收到了取消信号。
    timeoutMs: 60_000,
  });

  await expectOAuthError(pending, "aborted");
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 5_000, `取消应立刻生效，实际耗时 ${elapsed}ms`);
});

test("已取消的信号不会卡住：进入等待前就 abort 也能立刻返回", async () => {
  const controller = new AbortController();
  controller.abort();

  await expectOAuthError(
    loginServerV2WithLoopback({
      serverUrl: "http://127.0.0.1:8800",
      openExternal: () => undefined,
      fetchImpl: fetchWithMetadata(200),
      signal: controller.signal,
      timeoutMs: 60_000,
    }),
    "aborted",
  );
});
