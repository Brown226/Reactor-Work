import assert from "node:assert/strict";
import test from "node:test";
import {
  REACTOR_SERVER_CREDENTIAL_KEYS,
  REACTOR_SERVER_LOCAL_MODE_PASSWORD,
} from "../src/reactor-server/reactorServer.js";
import { createReactorServerService } from "../src/reactor-server/reactorServerService.js";

/**
 * 本地应急模式：在「服务端地址」框填固定口令即可跳过真实登录。
 * 这里用内存凭据库 + 必然失败的 apiClient 验证：
 *   1. 口令命中时完全不发网络请求；
 *   2. 落 localMode 标记后 getStatus 返回 loggedIn=true / localMode=true；
 *   3. 退出登录清掉标记。
 */
function createHarness() {
  const store = new Map<string, string>();
  let networkCalls = 0;
  const credentials = {
    async load(key: string) {
      return store.get(key) ?? null;
    },
    async save(key: string, value: string) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
  const apiClient = new Proxy(
    {},
    {
      get() {
        return () => {
          networkCalls += 1;
          throw new Error("本地模式不应发起网络请求");
        };
      },
    },
  );
  const service = createReactorServerService({
    apiClient: apiClient as never,
    credentials: credentials as never,
    providerSettings: {
      getView: async () => ({ providers: [] }),
      savePersonalProviderOverlay: async () => undefined,
      deletePersonalModel: async () => undefined,
    } as never,
  });
  return { service, store, networkCalls: () => networkCalls };
}

test("地址框填应急口令可进入本地模式且不发网络请求", async () => {
  const { service, store, networkCalls } = createHarness();
  const status = await service.login({
    serverUrl: REACTOR_SERVER_LOCAL_MODE_PASSWORD,
    username: "",
    password: "",
  });
  assert.equal(status.loggedIn, true);
  assert.equal(status.localMode, true);
  assert.equal(status.user, null);
  assert.equal(networkCalls(), 0);
  assert.ok(store.get(REACTOR_SERVER_CREDENTIAL_KEYS.localMode));
});

test("本地模式在重启后仍放行（getStatus 认标记）", async () => {
  const { service, store } = createHarness();
  store.set(REACTOR_SERVER_CREDENTIAL_KEYS.localMode, new Date().toISOString());
  const status = await service.getStatus();
  assert.equal(status.loggedIn, true);
  assert.equal(status.localMode, true);
});

test("退出登录清掉本地模式标记", async () => {
  const { service, store } = createHarness();
  store.set(REACTOR_SERVER_CREDENTIAL_KEYS.localMode, new Date().toISOString());
  await service.logout().catch(() => undefined);
  assert.equal(store.has(REACTOR_SERVER_CREDENTIAL_KEYS.localMode), false);
});
