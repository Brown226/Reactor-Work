import { app } from "electron";
import { join } from "node:path";
import { ZCODE_ENV } from "@zcode/shared";

export function resolveZCodeBuiltinProviderConfigFilePath(options?: {
  readonly appPath?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly isPackaged?: boolean;
  readonly resourcesPath?: string;
}): string {
  // 备注（不能为空的内置配置）：config/provider/zcode-builtin*.json 中
  // zcode-plan/off-peak/highspeed 的 baseUrl 仍指向官方 https://zcode.z.ai —— 属于官方套餐能力，
  // 企业服务端暂无对应接口；该文件受 release schema 校验（baseUrl 不能为空）故保留，
  // 登录后由企业服务端下发的 provider overlay 接管实际模型请求。若服务端后续提供对应网关，改这两份 JSON 即可。
  const explicitPath = (options?.env ?? process.env)["ZCODE_BUILTIN_PROVIDER_CONFIG_FILE"]?.trim();
  if (explicitPath) return explicitPath;
  if (options?.isPackaged ?? app.isPackaged) {
    return join(
      options?.resourcesPath ?? process.resourcesPath,
      "config/provider/zcode-builtin.json",
    );
  }
  // 开发态没有 resources 复制步骤，必须与构建注入的产品环境读取同一份源文件。
  const filename = ZCODE_ENV === "production" ? "zcode-builtin.json" : "zcode-builtin.test.json";
  return join(options?.appPath ?? app.getAppPath(), "../../config/provider", filename);
}
