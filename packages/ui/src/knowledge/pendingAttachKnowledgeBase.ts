/**
 * 「添加到会话」的跨页传递。
 *
 * ## 为什么需要它
 *
 * 知识库页和对话页是两个互不相识的窗口：知识库卡片知道要挂哪个库，对话侧的
 * 会话级范围（`SessionPane` 的 `knowledgeEnabled` / `knowledgeSelectedIds`）才是
 * 真正决定「这一轮检索哪些库」的地方。中间没有共同祖先能传一个 prop 过来。
 *
 * 这里用一个模块级单例做这件事，和 Octop 的 `pendingAttachKnowledgeBase` 同一套
 * 思路：知识库页只负责「登记一个待挂载的库 id」，对话页负责「消费掉并落到
 * 会话级范围里」。两边不需要知道对方存在，导航方式改变也不影响这条链路。
 *
 * ## 为什么带订阅
 *
 * 对话页可能是常驻的（`SessionPane` 不随切视图卸载），只靠 mount 时消费会漏掉
 * 「已经打开着对话页、又去知识库点了一下」的情况。所以登记时同步通知订阅者，
 * 让已挂载的对话页立刻生效；同时保留 `consume` 给晚挂载的场景兜底。
 *
 * ## 为什么还写 sessionStorage
 *
 * 内存单例在「登记完、对话页还没消费」的空档里遇到渲染进程重载（开发期热更新、
 * 窗口重新加载）就没了，表现为「点了添加到会话，之后什么也没发生」。落一份
 * sessionStorage：重载后新挂载的对话页仍然读得到，消费时两边一起清掉。
 * `storage` 事件用于同源窗口间同步清理/改写；window 监听按订阅者数量惰性挂载。
 */

type PendingAttachListener = (knowledgeBaseId: string) => void;

const STORAGE_KEY = "reactor:pending-attach-knowledge-base";

const listeners = new Set<PendingAttachListener>();
let pendingId = "";
let storageListenerBound = false;

function readStored(): string {
  try {
    if (typeof window === "undefined") return "";
    return window.sessionStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    /* 隐私模式/配额异常时退回纯内存语义 */
    return "";
  }
}

function writeStored(id: string): void {
  try {
    if (typeof window === "undefined") return;
    if (id) window.sessionStorage.setItem(STORAGE_KEY, id);
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* 存不下只损失「重载后仍可消费」这一层，不影响当前进程内交接 */
  }
}

function notifyListeners(knowledgeBaseId: string): void {
  for (const listener of listeners) {
    try {
      listener(knowledgeBaseId);
    } catch {
      /* 单个订阅者出错不能连累其他订阅者 */
    }
  }
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  const next = event.key === null ? "" : String(event.newValue ?? "").trim();
  if (next === pendingId) return;
  pendingId = next;
  if (next) notifyListeners(next);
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

/**
 * 登记一个待挂载到对话的库 id。
 *
 * 同一时刻只保留最后一个：连续点两个库时，用户最后一次意图才是真的，
 * 队列里堆起一串旧 id 只会让人不知道到底挂了哪些。
 */
export function setPendingAttachKnowledgeBaseId(id: string): void {
  const next = String(id || "").trim();
  if (!next) return;
  pendingId = next;
  writeStored(next);
  notifyListeners(next);
}

/** 只读当前登记值，不清空。 */
export function peekPendingAttachKnowledgeBaseId(): string {
  return pendingId || readStored();
}

/** 读走并清空；返回空字符串表示没有待挂载的库。 */
export function consumePendingAttachKnowledgeBaseId(): string {
  const current = pendingId || readStored();
  pendingId = "";
  writeStored("");
  return current;
}

/** 订阅新的登记事件；返回取消订阅函数。 */
export function onPendingAttachKnowledgeBase(listener: PendingAttachListener): () => void {
  listeners.add(listener);
  bindStorageListener();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) unbindStorageListener();
  };
}
