/**
 * 企业服务端协议模式（旧 JWT 链路 / Server-V2 原生 OAuth）。
 *
 * ## 为什么需要这个开关
 *
 * 客户端同时带了两套服务端实现：旧版 `/auth/login` + 网关令牌，与 Server-V2 的
 * OAuth + API Key。选哪一套原本写死在 `ZCODE_REACTOR_SERVER_API` 环境变量里，
 * 打包给客户后用户无从设置 —— 客户要么只有旧服务端、要么只有新服务端，
 * 但安装包是同一个。于是登录页需要一个「旧版 / 新版」切换，让用户自己选。
 *
 * ## 为什么存在文件里而不是设置项
 *
 * Host 在**进程启动时**就按协议创建对应的 service（两套实现的服务对象不同，
 * 不能中途互换）。设置项由 Host 启动后加载，此时 service 已经建好了；
 * 只有落在数据根下的独立 marker 文件，才能在 fork Host 之前被读到。
 * 与 `data-scope.json` 同一范式（见 `packages/services/src/userDataScope.ts`）。
 *
 * ## 默认值
 *
 * 默认 `v2`：1.5 起客户端全面迁移到 Server-V2，旧 `legacy` 协议已不再装配
 * （Host 启动时会强制把 marker 写成 `v2`）。保留本模块只用于读写 marker 与
 * 兼容旧安装留下的 `server-api.json`，不再作为协议选择依据。
 *
 * 约束：本文件经 barrel 被渲染层与 sandboxed preload 求值，**不得引入
 * `node:path` / `process.env`**；路径拼接留给 Node 消费方。
 */

/** 协议模式：`legacy` = 旧 JWT 链路；`v2` = Server-V2 原生 OAuth。 */
export type ReactorServerApiMode = "legacy" | "v2";

/** 环境变量覆盖键（优先级最高，供自动化测试与运维强制指定）。 */
export const ZCODE_REACTOR_SERVER_API_ENV_KEY = "ZCODE_REACTOR_SERVER_API";

/** marker 文件名：`{用户数据根}/server-api.json`。 */
export const ZCODE_SERVER_API_MARKER_FILE_NAME = "server-api.json";

/** 默认协议：1.5 起全面迁移 Server-V2（旧 legacy 协议不再装配）。 */
export const DEFAULT_REACTOR_SERVER_API_MODE: ReactorServerApiMode = "v2";

/** marker 文件内容；`updatedAt` 只供诊断，不参与判定。 */
export interface ZCodeServerApiMarker {
  api: ReactorServerApiMode;
  updatedAt?: string;
}

/**
 * 归一化协议值：只接受 `legacy` / `v2`，其余一律回落默认。
 *
 * 不做「猜」：拼错的 `v1`、`oauth`、`serverv2` 都当非法值处理。
 * 猜错的代价是用户连错协议、登录必然失败且报错指向地址，极难自查。
 */
export function normalizeReactorServerApiMode(value: unknown): ReactorServerApiMode {
  if (typeof value !== "string") return DEFAULT_REACTOR_SERVER_API_MODE;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "v2" || trimmed === "server-v2" || trimmed === "oauth") return "v2";
  if (trimmed === "legacy" || trimmed === "v1" || trimmed === "jwt") return "legacy";
  return DEFAULT_REACTOR_SERVER_API_MODE;
}

/** 从环境变量读协议覆盖（未设置或非法 = 默认 v2）。 */
export function readReactorServerApiModeFromEnv(
  env: Record<string, string | undefined>,
): ReactorServerApiMode {
  const raw = env[ZCODE_REACTOR_SERVER_API_ENV_KEY];
  return raw?.trim() ? normalizeReactorServerApiMode(raw) : DEFAULT_REACTOR_SERVER_API_MODE;
}

/** 解析 marker 文件：JSON 损坏或形状非法都回落默认，不抛（登录页不能因此打不开）。 */
export function parseZCodeServerApiMarkerFile(text: string): ZCodeServerApiMarker {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") {
      return { api: DEFAULT_REACTOR_SERVER_API_MODE };
    }
    const record = parsed as Record<string, unknown>;
    return {
      api: normalizeReactorServerApiMode(record.api),
      ...(typeof record.updatedAt === "string" ? { updatedAt: record.updatedAt } : {}),
    };
  } catch {
    return { api: DEFAULT_REACTOR_SERVER_API_MODE };
  }
}

/** 序列化 marker 文件内容。 */
export function stringifyZCodeServerApiMarkerFile(marker: ZCodeServerApiMarker): string {
  return JSON.stringify(marker);
}
