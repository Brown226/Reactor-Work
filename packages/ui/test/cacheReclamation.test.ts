/**
 * 路由/面板卸载与缓存回收回归（`npx tsx --test packages/ui/test/cacheReclamation.test.ts`）。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTaskListCacheDescriptor,
  buildTaskListCacheKeyFromDescriptor,
} from "../src/lib/taskQueryCache.js";
import {
  TASK_QUERY_CACHE_MAX_QUERY_KEYS,
  useTaskQueryCacheStore,
} from "../src/store/taskQueryCacheStore.js";
import {
  SESSION_DATA_LAYER_MAX_KEEP_WARM_ENTRIES,
  SessionDataLayer,
} from "../src/v4/sessionDataLayer.js";

function stubTransport() {
  const never = () => new Promise<never>(() => undefined);
  return {
    onFrame: () => () => undefined,
    onAssemblyFault: () => () => undefined,
    onRuntimeRestart: () => () => undefined,
    subscribe: never,
    activate() {},
    resync: never,
    unsubscribe: async () => undefined,
    sendCommand: never,
    queryCommands: never,
  };
}

test("SessionDataLayer 只保留有上限的 keep-warm 会话投影，dispose 清空", () => {
  const layer = new SessionDataLayer({
    transport: stubTransport() as never,
    keepWarmMs: 60_000,
  });
  for (let index = 0; index < 8; index += 1) {
    const lease = layer.acquire(`session-${index}`);
    lease.release();
  }
  assert.equal(layer.keepWarmEntryCount, SESSION_DATA_LAYER_MAX_KEEP_WARM_ENTRIES);
  assert.equal(layer.size, SESSION_DATA_LAYER_MAX_KEEP_WARM_ENTRIES);

  // 重新获取 keep-warm 中的会话会刷新 LRU 顺序，并重新变成活跃条目。
  const revived = layer.acquire("session-5");
  assert.equal(revived.openKind, "keep_warm");
  assert.equal(layer.keepWarmEntryCount, SESSION_DATA_LAYER_MAX_KEEP_WARM_ENTRIES - 1);
  revived.release();
  assert.equal(layer.keepWarmEntryCount, SESSION_DATA_LAYER_MAX_KEEP_WARM_ENTRIES);

  layer.dispose();
  assert.equal(layer.size, 0);
  assert.equal(layer.keepWarmEntryCount, 0);
});

test("任务查询缓存对 queryKey 数量设置上限，单条和批量写入都会淘汰最旧结果", () => {
  const store = useTaskQueryCacheStore;
  store.setState({ resultsByQueryKey: {}, taskMetaByEntityKey: {}, taskUnreadOverlayByEntityKey: {} });
  const descriptors = Array.from({ length: TASK_QUERY_CACHE_MAX_QUERY_KEYS + 11 }, (_, index) =>
    buildTaskListCacheDescriptor({
      kind: "active",
      workspaceScopes: [],
      sortBy: "updated",
      search: `query-${index}`,
      expanded: true,
    }),
  );
  for (const [index, descriptor] of descriptors.entries()) {
    store.getState().setQueryResult({
      queryKey: buildTaskListCacheKeyFromDescriptor(descriptor),
      descriptor,
      items: [],
      total: 0,
      hasMore: false,
    });
    if (index === 4) {
      // 让最早写入的结果明确拥有更旧时间戳，验证淘汰按 fetchedAt 而不是键名字典序。
      const state = store.getState();
      const firstKey = buildTaskListCacheKeyFromDescriptor(descriptors[0]!);
      store.setState({
        resultsByQueryKey: {
          ...state.resultsByQueryKey,
          [firstKey]: { ...state.resultsByQueryKey[firstKey]!, fetchedAt: 1 },
        },
      });
    }
  }
  const state = store.getState();
  assert.equal(Object.keys(state.resultsByQueryKey).length, TASK_QUERY_CACHE_MAX_QUERY_KEYS);
  assert.equal(state.resultsByQueryKey[buildTaskListCacheKeyFromDescriptor(descriptors[0]!)] ?? null, null);

  const batch = descriptors.map((descriptor, index) => ({
    queryKey: buildTaskListCacheKeyFromDescriptor(descriptor),
    descriptor: { ...descriptor, search: `batch-${index}` },
    items: [],
    total: 0,
    hasMore: false,
  }));
  for (const entry of batch) {
    entry.queryKey = buildTaskListCacheKeyFromDescriptor(entry.descriptor);
  }
  store.setState({ resultsByQueryKey: {}, taskMetaByEntityKey: {}, taskUnreadOverlayByEntityKey: {} });
  store.getState().setQueryResults(batch);
  assert.equal(
    Object.keys(store.getState().resultsByQueryKey).length,
    TASK_QUERY_CACHE_MAX_QUERY_KEYS,
  );
  store.setState({ resultsByQueryKey: {}, taskMetaByEntityKey: {}, taskUnreadOverlayByEntityKey: {} });
});
