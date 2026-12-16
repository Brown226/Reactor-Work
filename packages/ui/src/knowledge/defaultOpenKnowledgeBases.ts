/**
 * 「默认挂载」知识库（对标 Octop 的 `default_open`）。
 *
 * ## 语义
 *
 * Octop 里库有一个 `default_open` 布尔位：标了它的库，在会话 composer 的知识库
 * 范围里**默认被勾上**，用户不必每开一个新会话都手动去点一次。这就是「默认挂载」。
 *
 * ## 为什么存在 localStorage 而不是库里
 *
 * Octop 把它存在服务端，是因为它有多用户、多端、管理员统一分配的场景。这里是
 * 单用户本地应用：没有多端同步、没有管理员下发，一个库对本机「是否默认挂载」
 * 就是一条本地偏好，和 `zcode-knowledge-hub-view`（卡片/表格视图）同一层。
 * 存 sidecar 需要改表结构 + 迁移 + 重新 stage 打包，换来的只是「换台机器要重设」，
 * 得不偿失。真要跨机同步时，再把这份列表上提到 base 字段即可，UI 侧接口不变。
 *
 * ## 为什么带订阅与 storage 事件
 *
 * 标注动作发生在知识库页，消费方（对话页的 composer、会话级范围）通常是常驻的，
 * 只靠挂载时读一次会漏掉「对话页开着、用户又去改了默认挂载」的情况。
 * 同源多窗口（Electron 多窗口 / 浏览器多标签）还要靠 `storage` 事件把另一窗口的
 * 修改同步过来；监听器按订阅者数量惰性挂载，避免每个组件各自注册 window 监听。
 */

const STORAGE_KEY = "zcode-knowledge-default-open-ids";

type DefaultOpenListener = (ids: string[]) => void;

const listeners = new Set<DefaultOpenListener>();
let storageListenerBound = false;
let lastNotifiedRaw: string | null = null;

function normalizeIds(ids: unknown[]): string[] {
  return [...new Set(ids.map((id) => String(id ?? "").trim()).filter(Boolean))];
}

/** 读当前列表；localStorage 不可用（隐私模式）时当空处理，不抛。 */
export function readDefaultOpenBaseIds(): string[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeIds(parsed);
  } catch {
    return [];
  }
}

/** 某个库是否被标为默认挂载。 */
export function isDefaultOpenBase(id: string): boolean {
  const target = String(id || "").trim();
  if (!target) return false;
  return readDefaultOpenBaseIds().includes(target);
}

function notifyListeners(ids: string[]): void {
  for (const listener of listeners) {
    try {
      listener(ids);
    } catch {
      /* 单个订阅者出错不连累其他订阅者 */
    }
  }
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  const next = readDefaultOpenBaseIds();
  const raw = JSON.stringify(next);
  if (raw === lastNotifiedRaw) return;
  lastNotifiedRaw = raw;
  notifyListeners(next);
}

function bindStorageListener(): void {
  if (storageListenerBound) return;
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  window.addEventListener("storage", handleStorageEvent);
  storageListenerBound = true;
}

function unbindStorageListener(): void {
  if (!storageListenerBound) return;
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("storage", handleStorageEvent);
  }
  storageListenerBound = false;
}

function writeAndNotify(ids: string[]): string[] {
  const next = normalizeIds(ids);
  const raw = JSON.stringify(next);
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    /* 写不进去也不影响返回值：调用方按返回的列表更新 UI */
  }
  lastNotifiedRaw = raw;
  notifyListeners(next);
  return next;
}

/** 设置单个库的默认挂载状态；返回更新后的完整列表。 */
export function setDefaultOpenBase(id: string, on: boolean): string[] {
  const target = String(id || "").trim();
  if (!target) return readDefaultOpenBaseIds();
  const current = readDefaultOpenBaseIds();
  if (on) {
    return current.includes(target) ? current : writeAndNotify([...current, target]);
  }
  return current.includes(target)
    ? writeAndNotify(current.filter((item) => item !== target))
    : current;
}

/** 某库的默认挂载取反；返回更新后的完整列表。 */
export function toggleDefaultOpenBase(id: string): string[] {
  return setDefaultOpenBase(id, !isDefaultOpenBase(id));
}

/** 订阅默认挂载列表变化；返回取消订阅函数。 */
export function onDefaultOpenBasesChange(listener: DefaultOpenListener): () => void {
  listeners.add(listener);
  bindStorageListener();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) unbindStorageListener();
  };
}
