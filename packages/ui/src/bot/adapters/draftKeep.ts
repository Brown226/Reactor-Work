/**
 * [本地定制] 草稿跟随会话 —— 移植自上游 DS-Bot v0.3.8 `src/client/draft-keep.js`（#1248）。
 *
 * 上游把草稿文本存浏览器 storage（按 chatId），附件存在内存里，因为附件不能序列化。
 * Reactor 的 composer 只有文本（无附件轨），所以这里只保留文本那一半：
 *
 * - 草稿按**会话**（不是 chat）存 localStorage，切换会话/重挂载时取回；
 * - 键里带 workspaceIdentity 作用域，避免多工作区互相覆盖；
 * - 空草稿即删除条目，不留垃圾；
 * - 会话被删除时清理对应条目。
 *
 * 状态所有者仍是 composer 的局部 state；本模块只做「读写快照」，不持有 UI 状态，
 * 因此不会与 `shell/chat.js` 的 `text` 形成第二份真相。
 */

const KEY_PREFIX = "ds-bot:drafts:";

/** 存储 key：工作区作用域 + 会话 id。 */
export function draftKey(scope: string, sessionId: string): string {
  return `${KEY_PREFIX}${scope}::${sessionId}`;
}

function storageOf(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 读回一个会话的草稿；没有则空串。 */
export function readDraft(
  scope: string,
  sessionId: string,
  storage: Storage | null = storageOf(),
): string {
  if (!storage || !sessionId) return "";
  try {
    const value = storage.getItem(draftKey(scope, sessionId));
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** 保存一个会话的草稿；空串删除条目。 */
export function keepDraft(
  scope: string,
  sessionId: string,
  text: string,
  storage: Storage | null = storageOf(),
): void {
  if (!storage || !sessionId) return;
  const key = draftKey(scope, sessionId);
  try {
    if (text === "") storage.removeItem(key);
    else storage.setItem(key, text);
  } catch {
    /* 存储不可用（隐私模式 / 配额满）：草稿只在本次挂载内有效。 */
  }
}

/**
 * 清理已删除会话的草稿。只删点名的会话：storage 由本浏览器打开过的所有团队共享，
 * 别的团队的会话不在本次名单里，不能一起清。
 */
export function pruneDrafts(
  scope: string,
  gone: readonly string[],
  storage: Storage | null = storageOf(),
): void {
  if (!storage || gone.length === 0) return;
  try {
    for (const sessionId of gone) storage.removeItem(draftKey(scope, sessionId));
  } catch {
    /* ignore */
  }
}
