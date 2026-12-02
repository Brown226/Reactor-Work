/**
 * 桌面端知识库网关的启动与生命周期。
 *
 * ## 为什么单独一个模块
 *
 * `index.ts` 已经 2600+ 行，且启动流程本身很密（启动门禁、窗口恢复、Host 预热）。
 * 把网关的「起 / 停 / 数据目录解析」抽出来，主流程只留一行调用。
 *
 * ## 数据目录
 *
 * Web 端用 `<用户数据根>/knowledge`（`getZCodeDataRootDir()`）。桌面端**不复制
 * 这个值**：Electron 的 `userData` 由主进程用 `app.setPath` 显式指定过
 * （见 index.ts 的 `runtimeUserDataPath`），可能被环境变量覆盖。所以这里
 * 从 `app.getPath("userData")` 推导，保证与桌面端其它用户数据同源。
 *
 * ## 失败处理
 *
 * 网关起不来（端口耗尽 / sidecar 二进制缺失）**不能阻断应用启动** ——
 * 知识库是附加能力，主流程是对话。失败时返回 null，渲染进程收到「引擎未启动」
 * 的空态，用户看到的是「知识库不可用」而不是「整个应用打不开」。
 */
import { join } from "node:path";

import { app } from "electron";

import type { LocalKnowledgeGatewayAuth } from "@zcode/shared";
import {
  startKnowledgeGateway,
  type KnowledgeGatewayHandle,
} from "@zcode/server";
import {
  createCredentialService,
  loadServerV2KnowledgeModelConfig,
} from "@zcode/services/node";

let handle: KnowledgeGatewayHandle | null = null;
let starting: Promise<KnowledgeGatewayHandle | null> | null = null;
const knowledgeModelCredentials = createCredentialService();

/** 知识库数据根目录：与桌面端其它用户数据同在 `userData` 下。 */
export function resolveKnowledgeDataRoot(): string {
  return join(app.getPath("userData"), "knowledge");
}

/**
 * 启动知识库网关（幂等）。返回 `null` 表示启动失败，调用方应继续启动流程。
 */
export async function ensureKnowledgeGateway(
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void },
): Promise<KnowledgeGatewayHandle | null> {
  if (handle) return handle;
  if (starting) return starting;

  starting = (async () => {
    try {
      const dataRoot = resolveKnowledgeDataRoot();
      const started = await startKnowledgeGateway({
        dataRoot,
        getModelConfig: () => loadServerV2KnowledgeModelConfig(knowledgeModelCredentials),
      });
      handle = started;
      logger.info("[knowledge-gateway] 已启动", started.baseUrl, "dataRoot:", dataRoot);
      return started;
    } catch (error) {
      logger.warn("[knowledge-gateway] 启动失败，知识库入口将不可用", error);
      return null;
    } finally {
      starting = null;
    }
  })();

  return starting;
}

/**
 * 渲染进程 / Agent 连接网关所需的地址与 token。
 *
 * token 只交给本应用的 renderer 与 Agent 子进程，不写日志、不落盘。
 */
export function getKnowledgeGatewayAuth(): LocalKnowledgeGatewayAuth | null {
  if (!handle) return null;
  return { url: handle.baseUrl, token: handle.token };
}

/** 关停网关。幂等；进程退出时必须调用，否则 sidecar 常驻进程会残留。 */
export async function shutdownKnowledgeGateway(): Promise<void> {
  const current = handle;
  handle = null;
  if (!current) return;
  try {
    await current.close();
  } catch {
    // 关闭失败不抛：进程正在退出，抛出去也没人能处理。
  }
}
