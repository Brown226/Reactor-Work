/**
 * 知识库视图入口。
 *
 * `KnowledgeView` 是宿主壳（注入本地网关凭据与模型目录），
 * 真正渲染的是移植自 EvoFlow 的整页界面 `knowledge-owned.jsx`。
 * 2026-11-30 定稿：功能与交互优先复用既有页面，不再另画一套。
 */
export { KnowledgeView } from "./KnowledgeView.js";
