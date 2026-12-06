import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * 桌面构建期可选能力的唯一解析入口：ARMS RUM 上报、事件上报、自动更新、服务端协议。
 * 优先级：构建进程环境变量 > config/private/build-defaults.json（仅内部仓库存在）> 关闭。
 * 规则见 docs/desktop/build-time-optional-capabilities.md。
 */
export const PRIVATE_BUILD_DEFAULTS_PATH = resolve(
  import.meta.dirname,
  "../config/private/build-defaults.json",
);

const ENABLED_VALUES = new Set(["1", "true", "yes"]);

/**
 * 服务端协议档：`v2`（Server-V2 原生 OAuth + API Key）或 `legacy`（旧 JWT/gateway-token）。
 *
 * 为什么必须在构建期定死、不能只靠运行时环境变量：
 * 安装包发到客户机器后，没有任何途径给桌面进程注入 `ZCODE_REACTOR_SERVER_API`。
 * 之前这个开关只读 `process.env`，等于 V1.x 产品线**在客户现场无法选择旧协议**，
 * 只能默认走 V2 —— 而 V1.2~V1.6 全部跑旧服务端，一装就连不上。
 *
 * 语义：空/未设置 = 跟随代码默认（V2），保持开发与本机现状不变；
 * 发 V1.x 时由发版脚本显式传 `legacy`，避免「改了默认值把 dev 环境打挂」。
 */
const SERVER_API_VALUES = new Set(["v2", "legacy"]);

function resolveServerApi(value) {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return "";
  if (!SERVER_API_VALUES.has(normalized)) {
    throw new Error(`invalid ZCODE_REACTOR_SERVER_API=${value}; expected v2 or legacy`);
  }
  return normalized;
}

async function readPrivateDefaults(path) {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`构建期私有默认配置必须是 JSON 对象：${path}`);
    }
    return parsed;
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw error;
  }
}

function pickValue(env, defaults, key) {
  // 环境变量显式设置（包括空字符串）时优先，空字符串表示关闭该项能力
  if (typeof env[key] === "string") return env[key].trim();
  const value = defaults[key];
  return typeof value === "string" ? value.trim() : "";
}

export async function resolveBuildTimeConfig(
  env = process.env,
  { defaultsPath = PRIVATE_BUILD_DEFAULTS_PATH } = {},
) {
  const defaults = await readPrivateDefaults(defaultsPath);
  return {
    armsRumEndpoint: pickValue(env, defaults, "ZCODE_ARMS_RUM_ENDPOINT"),
    telemetryReportEndpoint: pickValue(env, defaults, "ZCODE_TELEMETRY_REPORT_ENDPOINT"),
    autoUpdateEnabled: ENABLED_VALUES.has(
      pickValue(env, defaults, "ZCODE_AUTO_UPDATE").toLowerCase(),
    ),
    serverApi: resolveServerApi(pickValue(env, defaults, "ZCODE_REACTOR_SERVER_API")),
  };
}

export function createBuildTimeConfigDefines(config) {
  return {
    __ZCODE_ARMS_RUM_ENDPOINT__: JSON.stringify(config.armsRumEndpoint),
    __ZCODE_TELEMETRY_REPORT_ENDPOINT__: JSON.stringify(config.telemetryReportEndpoint),
    __ZCODE_AUTO_UPDATE_ENABLED__: JSON.stringify(config.autoUpdateEnabled),
    // 空串 = 跟随代码默认（V2）；"legacy" = V1.x 产品线锁定旧协议。
    __ZCODE_REACTOR_SERVER_API__: JSON.stringify(config.serverApi),
  };
}
