/**
 * 知识库前端本地偏好状态回归（`npx tsx --test packages/ui/test/knowledgeStateStores.test.ts`）。
 * 覆盖默认挂载的 localStorage 持久化、跨窗口 storage 同步与订阅生命周期，
 * 以及「添加到会话」pending 单例的 sessionStorage 兜底与消费清理。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  isDefaultOpenBase,
  onDefaultOpenBasesChange,
  readDefaultOpenBaseIds,
  setDefaultOpenBase,
  toggleDefaultOpenBase,
} from "../src/knowledge/defaultOpenKnowledgeBases.js";
import {
  consumePendingAttachKnowledgeBaseId,
  onPendingAttachKnowledgeBase,
  peekPendingAttachKnowledgeBaseId,
  setPendingAttachKnowledgeBaseId,
} from "../src/knowledge/pendingAttachKnowledgeBase.js";

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
};
type WindowListener = (event: unknown) => void;

function createStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
  };
}

const windowListeners = new Map<string, Set<WindowListener>>();
const fakeWindow = {
  localStorage: createStorage(),
  sessionStorage: createStorage(),
  addEventListener(type: string, listener: WindowListener) {
    const set = windowListeners.get(type) ?? new Set<WindowListener>();
    set.add(listener);
    windowListeners.set(type, set);
  },
  removeEventListener(type: string, listener: WindowListener) {
    windowListeners.get(type)?.delete(listener);
  },
};
(globalThis as { window?: unknown }).window = fakeWindow;

function emitStorage(storageArea: StorageLike, key: string | null, newValue: string | null) {
  for (const listener of [...(windowListeners.get("storage") ?? [])]) {
    listener({ key, newValue, storageArea });
  }
}

test("默认挂载：读写、取反并过滤脏值", () => {
  fakeWindow.localStorage.clear();
  assert.deepEqual(readDefaultOpenBaseIds(), []);
  assert.equal(isDefaultOpenBase("kb1"), false);
  assert.deepEqual(setDefaultOpenBase("kb1", true), ["kb1"]);
  assert.equal(isDefaultOpenBase(" kb1 "), true);
  assert.deepEqual(toggleDefaultOpenBase("kb1"), []);
  fakeWindow.localStorage.setItem("zcode-knowledge-default-open-ids", "{bad");
  assert.deepEqual(readDefaultOpenBaseIds(), []);
});

test("默认挂载：订阅通知与跨窗口 storage 同步只触发一次", () => {
  fakeWindow.localStorage.clear();
  const seen: string[][] = [];
  const unsubscribe = onDefaultOpenBasesChange((ids) => seen.push(ids));
  try {
    setDefaultOpenBase("kb-a", true);
    assert.deepEqual(seen, [["kb-a"]]);
    fakeWindow.localStorage.setItem("zcode-knowledge-default-open-ids", JSON.stringify(["kb-ext"]));
    emitStorage(fakeWindow.localStorage, "zcode-knowledge-default-open-ids", JSON.stringify(["kb-ext"]));
    assert.deepEqual(readDefaultOpenBaseIds(), ["kb-ext"]);
    assert.deepEqual(seen, [["kb-a"], ["kb-ext"]]);
    emitStorage(fakeWindow.localStorage, "zcode-knowledge-default-open-ids", JSON.stringify(["kb-ext"]));
    assert.equal(seen.length, 2, "相同值不应重复通知");
    emitStorage(fakeWindow.localStorage, "unrelated-key", "x");
    assert.equal(seen.length, 2, "无关 key 不应触发通知");
  } finally {
    unsubscribe();
  }
  assert.equal(windowListeners.get("storage")?.size ?? 0, 0, "最后一个订阅取消后应解绑 window listener");
});

test("默认挂载：多个订阅者共享同一个 window storage listener", () => {
  fakeWindow.localStorage.clear();
  const offA = onDefaultOpenBasesChange(() => {});
  const offB = onDefaultOpenBasesChange(() => {});
  assert.equal(windowListeners.get("storage")?.size ?? 0, 1);
  offA();
  assert.equal(windowListeners.get("storage")?.size ?? 0, 1);
  offB();
  assert.equal(windowListeners.get("storage")?.size ?? 0, 0);
});

test("添加到会话：登记、订阅、消费清理与 storage 事件同步", () => {
  fakeWindow.sessionStorage.clear();
  assert.equal(peekPendingAttachKnowledgeBaseId(), "");
  const seen: string[] = [];
  const unsubscribe = onPendingAttachKnowledgeBase((id) => seen.push(id));
  try {
    setPendingAttachKnowledgeBaseId(" kb-1 ");
    assert.equal(peekPendingAttachKnowledgeBaseId(), "kb-1");
    assert.equal(fakeWindow.sessionStorage.getItem("reactor:pending-attach-knowledge-base"), "kb-1");
    assert.deepEqual(seen, ["kb-1"]);
    assert.equal(consumePendingAttachKnowledgeBaseId(), "kb-1");
    assert.equal(peekPendingAttachKnowledgeBaseId(), "");
    assert.equal(fakeWindow.sessionStorage.getItem("reactor:pending-attach-knowledge-base"), null);

    emitStorage(fakeWindow.sessionStorage, "reactor:pending-attach-knowledge-base", "kb-2");
    assert.equal(peekPendingAttachKnowledgeBaseId(), "kb-2");
    assert.deepEqual(seen, ["kb-1", "kb-2"]);
    assert.equal(consumePendingAttachKnowledgeBaseId(), "kb-2");
  } finally {
    unsubscribe();
  }
  assert.equal(windowListeners.get("storage")?.size ?? 0, 0);
});
