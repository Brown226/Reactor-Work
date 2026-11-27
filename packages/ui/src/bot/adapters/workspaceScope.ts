/**
 * [本地定制] 当前 Agents 集群的工作区作用域。
 *
 * 为什么单独一个模块：草稿（`adapters/draftKeep.js`）按「工作区 + 会话」存 localStorage，
 * 而 composer 在 `shell/chat.js` 深处，拿不到 `BotClusterView` 的 props。
 * 这里登记一份只读作用域字符串，与 `botStoreFacade` 的「当前挂载实例」同一套路，
 * 不持有业务状态。
 *
 * 身份口径与 AGENTS.md 一致：`workspaceIdentity?.trim() || workspacePath`。
 */
let scope = "default";

/** 由视图在挂载时登记；返回注销函数（只释放自己登记的那份）。 */
export function registerWorkspaceScope(next: string | undefined | null): () => void {
  const value = typeof next === "string" && next.trim() !== "" ? next.trim() : "default";
  scope = value;
  return () => {
    if (scope === value) scope = "default";
  };
}

/** 当前作用域，永远非空。 */
export function currentWorkspaceScope(): string {
  return scope;
}
