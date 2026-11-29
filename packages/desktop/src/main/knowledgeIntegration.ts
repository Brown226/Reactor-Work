/**
 * 知识库整合入口：把认证服务、视图控制器与 IPC 一次装配好。
 *
 * 单独一个模块的理由与 `knowledgeGateway.ts` 相同：`index.ts` 启动流程已经很密，
 * 这里只暴露一个 `installKnowledgeIntegration()`，主流程留一行调用。
 *
 * ## 配置来源
 *
 * - 服务地址（`knowledgeBaseUrl` / `knowledgeWebUrl`）来自应用设置；
 * - 管理员凭据来自环境变量 `REACTOR_KNOWLEDGE_ADMIN_EMAIL` / `_PASSWORD`。
 *
 * 为什么管理员凭据走环境变量而不是设置页：它是**部署级**秘密（一套 WeKnora
 * 对应一份），不属于终端用户偏好；写进设置会随设置同步/导出泄漏。
 * 企业部署时在镜像或启动脚本里注入即可。
 *
 * ## 失败处理
 *
 * 未配置时**不报错**：知识库入口会通过 `GetKnowledgeConfigStatus` 得知未配置
 * 并展示「去配置」，而不是让应用启动失败。
 */
import { safeStorage } from "electron";

import { getAppConfigDir } from "@zcode/services/node";

import { createKnowledgeViewController } from "./knowledgeViewController.js";
import { registerKnowledgeIpcHandlers } from "./knowledgeIpc.js";
import {
  createWeKnoraAuthService,
  type WeKnoraAuthConfig,
} from "./weknoraAuthService.js";

export interface KnowledgeIntegrationLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

export interface KnowledgeIntegrationOptions {
  /** 读取当前应用设置中的知识库地址（异步，与 settingService 的接口一致）。 */
  readonly readSettings: () => Promise<{
    knowledgeBaseUrl?: string;
    knowledgeWebUrl?: string;
  }>;
  readonly logger: KnowledgeIntegrationLogger;
}

let installed = false;
/** 最近一次读到的设置快照：IPC 是同步回调，用快照避免每次请求都读盘。 */
let cachedSettings: { knowledgeBaseUrl?: string; knowledgeWebUrl?: string } = {};

/**
 * 从设置 + 环境变量组装 WeKnora 配置。
 *
 * **前端地址必须显式填写，不再从服务地址推导。**
 *
 * [踩过的坑 2026-11-27] 原实现按「去掉 `/api/v1`」推导，得到
 * `http://host:8080`。但 WeKnora 的标准部署是 frontend 容器映射 **80**、
 * app 容器映射 **8080** —— 端口不同，推导出来的地址指向 API 根，页面里
 * 直接显示 `{"error":"Unauthorized: missing authentication"}`。
 * 这种错误看起来像认证失败，实际只是地址填错了端口，极难排查。
 */
export function resolveWeKnoraConfig(
  settings: { knowledgeBaseUrl?: string; knowledgeWebUrl?: string },
  env: NodeJS.ProcessEnv = process.env,
): WeKnoraAuthConfig | null {
  const baseUrl = settings.knowledgeBaseUrl?.trim().replace(/\/+$/, "") ?? "";
  if (!baseUrl) return null;

  const webUrl = settings.knowledgeWebUrl?.trim().replace(/\/+$/, "") ?? "";

  const adminEmail = env.REACTOR_KNOWLEDGE_ADMIN_EMAIL?.trim() ?? "";
  const adminPassword = env.REACTOR_KNOWLEDGE_ADMIN_PASSWORD ?? "";

  return { baseUrl, webUrl, adminEmail, adminPassword };
}

/**
 * 判断某个地址看起来是「前端页面」还是「API」。
 *
 * 用于设置页的「测试连接」：抓 HTML 看是不是页面。API 根通常返回 JSON，
 * 页面返回 `text/html` 且带 `<html` / `<!doctype`。
 *
 * 返回 `"page"` / `"api"` / `"unknown"`，不发日志、不含凭据。
 */
export function classifyKnowledgeWebResponse(contentType: string, body: string): "page" | "api" | "unknown" {
  const type = contentType.toLowerCase();
  const head = body.slice(0, 512).toLowerCase();
  if (type.includes("text/html") || head.includes("<!doctype html") || head.includes("<html")) {
    return "page";
  }
  if (type.includes("application/json") || head.trimStart().startsWith("{")) {
    return "api";
  }
  return "unknown";
}

/**
 * 安装知识库整合。幂等：重复调用只生效一次。
 *
 * 返回是否成功安装；未配置服务地址时仍会安装（入口显示「去配置」），
 * 只有装配本身抛错才返回 false。
 */
export function installKnowledgeIntegration(options: KnowledgeIntegrationOptions): boolean {
  if (installed) return true;
  const { readSettings, logger } = options;

  try {
    const auth = createWeKnoraAuthService({
      loadConfig: () => resolveWeKnoraConfig(cachedSettings),
      statePath: joinSafe(getAppConfigDir(), "weknora-auth.json"),
    });
    const controller = createKnowledgeViewController({
      auth,
      loadConfig: () => {
        const config = resolveWeKnoraConfig(cachedSettings);
        return config ? { webUrl: config.webUrl } : null;
      },
      logger,
    });
    registerKnowledgeIpcHandlers({
      auth,
      controller,
      loadConfig: () => resolveWeKnoraConfig(cachedSettings),
      logger,
      // 每次处理请求前刷新一次设置快照：用户在设置页改了地址后，
      // 不需要重启应用就能生效。IPC 处理器是同步回调，读不到 Promise，
      // 所以由它先 await 这个刷新。
      refreshSettings: async () => {
        try {
          cachedSettings = await readSettings();
        } catch (error) {
          logger.warn("[knowledge] 刷新知识库设置失败", error);
        }
      },
    });

    installed = true;
    // 首次填充快照；读取失败只影响「是否已配置」的展示，不影响已安装的 IPC。
    void readSettings()
      .then((settings) => {
        cachedSettings = settings;
        const resolved = resolveWeKnoraConfig(settings);
        logger.info(
          "[knowledge] 整合已安装；服务地址=",
          resolved?.baseUrl ?? "(未配置)",
          "加密存储可用=",
          safeStorage.isEncryptionAvailable(),
        );
      })
      .catch((error: unknown) => {
        logger.warn("[knowledge] 读取知识库设置失败", error);
      });
    return true;
  } catch (error) {
    // 装配失败不阻断应用启动：知识库是附加能力，主流程是对话。
    logger.warn("[knowledge] 整合安装失败，知识库入口将不可用", error);
    return false;
  }
}

function joinSafe(dir: string, file: string): string {
  return dir.endsWith("/") || dir.endsWith("\\") ? `${dir}${file}` : `${dir}/${file}`;
}
