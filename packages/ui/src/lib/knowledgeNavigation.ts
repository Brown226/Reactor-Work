/**
 * 从任意工作区子视图跳转到知识库。
 *
 * `workspaceMainView` 是 App 的局部 state，单改 `location.hash` 只会更新知识库
 * 内部路由，外层仍停在对话页。因此跳转请求同时做两件事：
 * 1. 更新 hash，让知识库内部路由定位到具体库/文档；
 * 2. 派发事件，让 App 把主视图切到 knowledge。
 */
export const KNOWLEDGE_NAVIGATION_EVENT = "reactor:knowledge-navigation";

export function requestKnowledgeNavigation(hash: string): void {
  window.location.hash = hash;
  window.dispatchEvent(new CustomEvent(KNOWLEDGE_NAVIGATION_EVENT));
}
