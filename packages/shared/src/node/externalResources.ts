/**
 * 独立资源包（Resource Pack）定位。
 *
 * 1.5.0 起，体积大且很少变化的资产（预装文档工具 / office 引擎 / wordcraft /
 * file-tools / dwg-tools / knowledge-engines / 工程 runtime）不再打进主安装包，
 * 而是由独立的资源包安装到用户数据目录。主包与资源包解耦后，后续版本只需重打
 * 约 450 MB 的主包。
 *
 * 解析顺序：显式 env `REACTOR_RESOURCES_ROOT` → 各平台用户目录下的
 * `Reactor/resources/current`。资源包安装器负责写入并更新该目录。
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

export const EXTERNAL_RESOURCES_ENV = "REACTOR_RESOURCES_ROOT";
export const EXTERNAL_RESOURCES_DIR_NAME = "current";

export function resolveExternalResourcesRoot(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env[EXTERNAL_RESOURCES_ENV]?.trim();
  if (explicit) return explicit;

  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    return localAppData
      ? join(localAppData, "Reactor", "resources", EXTERNAL_RESOURCES_DIR_NAME)
      : null;
  }
  if (process.platform === "darwin") {
    const home = env.HOME?.trim();
    return home
      ? join(
          home,
          "Library",
          "Application Support",
          "Reactor",
          "resources",
          EXTERNAL_RESOURCES_DIR_NAME,
        )
      : null;
  }
  const dataHome =
    env.XDG_DATA_HOME?.trim() || (env.HOME ? join(env.HOME, ".local", "share") : null);
  return dataHome ? join(dataHome, "Reactor", "resources", EXTERNAL_RESOURCES_DIR_NAME) : null;
}

/** 资源包内某个子目录；目录不存在时返回 null，便于直接拼进候选链。 */
export function externalResourceDir(...segments: string[]): string | null {
  const root = resolveExternalResourcesRoot();
  if (!root) return null;
  const target = join(root, ...segments);
  return existsSync(target) ? target : null;
}
