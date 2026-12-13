/**
 * 独立资源包（Resource Pack）定位。
 *
 * 1.5.0 起，体积大且很少变化的资产（预装文档工具 / office 引擎 / wordcraft /
 * file-tools / dwg-tools / knowledge-engines / 工程 runtime）不再打进主安装包，
 * 而是由独立的资源包安装到用户数据目录。主包与资源包解耦后，后续版本只需重打
 * 约 450 MB 的主包。
 *
 * 2.0（2026-12-12）起支持组件维度：`<base>/packs/<component>/current`。
 * 旧的单包目录 `<base>/current` 仍然识别，用于兼容升级前装好的机器。
 *
 * 解析顺序：显式 env `REACTOR_RESOURCES_ROOT` 优先；它指向的既可以是组件根目录
 * （旧语义，直接含资源），也可以是 `resources` 这一层（新语义，内含 packs/）。
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const EXTERNAL_RESOURCES_ENV = "REACTOR_RESOURCES_ROOT";
export const EXTERNAL_RESOURCES_DIR_NAME = "current";
export const EXTERNAL_RESOURCES_PACKS_DIR_NAME = "packs";

/** 资源根的上层目录（Windows: `%LOCALAPPDATA%\Reactor\resources`）。 */
export function resolveExternalResourcesBase(env: NodeJS.ProcessEnv = process.env): string | null {
  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    return localAppData ? join(localAppData, "Reactor", "resources") : null;
  }
  if (process.platform === "darwin") {
    const home = env.HOME?.trim();
    return home ? join(home, "Library", "Application Support", "Reactor", "resources") : null;
  }
  const dataHome =
    env.XDG_DATA_HOME?.trim() || (env.HOME ? join(env.HOME, ".local", "share") : null);
  return dataHome ? join(dataHome, "Reactor", "resources") : null;
}

/**
 * 旧语义：单包 `current` 目录。
 *
 * env 覆盖时按原样返回（历史部署把 env 直接指向含资源的目录），不追加 `current`。
 */
export function resolveExternalResourcesRoot(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env[EXTERNAL_RESOURCES_ENV]?.trim();
  if (explicit) return explicit;
  const base = resolveExternalResourcesBase(env);
  return base ? join(base, EXTERNAL_RESOURCES_DIR_NAME) : null;
}

/** 组件维度：`<base>/packs/<component>/current`；未给组件时退回旧单包目录。 */
export function resolveExternalResourcePackRoot(
  component: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const base = resolveExternalResourcesBase(env);
  if (!base) return null;
  const normalized = component.trim();
  if (!normalized) return resolveExternalResourcesRoot(env);
  // env 覆盖时把它当作 resources 这一层；未设置时用平台默认目录。
  const root = env[EXTERNAL_RESOURCES_ENV]?.trim() || base;
  return join(root, EXTERNAL_RESOURCES_PACKS_DIR_NAME, normalized, EXTERNAL_RESOURCES_DIR_NAME);
}

/** 已安装的组件目录（只返回真实存在且有内容的目录）。 */
export function listExternalResourcePackRoots(
  env: NodeJS.ProcessEnv = process.env,
): Array<{ component: string; root: string }> {
  const base = resolveExternalResourcesBase(env);
  if (!base) return [];
  const packsDir = join(base, EXTERNAL_RESOURCES_PACKS_DIR_NAME);
  let entries: string[] = [];
  try {
    entries = readdirSync(packsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  return entries
    .map((component) => ({
      component,
      root: join(packsDir, component, EXTERNAL_RESOURCES_DIR_NAME),
    }))
    .filter((item) => existsSync(item.root));
}

/** 资源包内某个子目录；目录不存在时返回 null，便于直接拼进候选链。 */
export function externalResourceDir(...segments: string[]): string | null {
  const root = resolveExternalResourcesRoot();
  if (!root) return null;
  const target = join(root, ...segments);
  return existsSync(target) ? target : null;
}
