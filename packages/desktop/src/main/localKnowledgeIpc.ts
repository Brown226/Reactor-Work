/**
 * 本地知识库 IPC：把网关地址与访问 token 交给 renderer。
 *
 * token 每次应用启动重新生成，只存在主进程内存里；这里只按请求返回，
 * 不写日志、不落盘。网关未启动时返回 null，UI 显示「引擎未启动」空态。
 */
import { ipcMain } from "electron";

import { PlatformChannels } from "@zcode/shared";

import { getKnowledgeGatewayAuth } from "./knowledgeGateway.js";

export interface RegisterLocalKnowledgeIpcOptions {
  readonly logger?: {
    warn: (...args: unknown[]) => void;
  };
}

export function registerLocalKnowledgeIpc(options: RegisterLocalKnowledgeIpcOptions = {}): void {
  ipcMain.handle(PlatformChannels.GetLocalKnowledgeGatewayAuth, () => {
    const auth = getKnowledgeGatewayAuth();
    if (!auth) {
      // 只在取用时提示一次即可；调用方会展示空态，不需要每次渲染都刷日志。
      options.logger?.warn("[local-knowledge] 网关未启动，无法提供地址");
      return null;
    }
    return auth;
  });
}
