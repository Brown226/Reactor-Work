/**
 * workspace-plugin-declaration 契约示例：启动发现、打开会话的实时目录与信任写入共用同一份实现。
 */
import type { WorkspacePluginDeclarationContract } from "./contract.js";
import { inspectWorkspacePluginRoot, workspacePluginRootKey } from "./index.js";

export const workspacePluginDeclarationExample: WorkspacePluginDeclarationContract = {
  workspacePluginRootKey,
  inspectWorkspacePluginRoot,
};
