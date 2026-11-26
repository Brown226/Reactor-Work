import { loadBrowserStorageState, resolveDefaultBrowserStatePath } from "./contract.js";

/** 读取默认位置的浏览器存储状态；文件缺失时返回 undefined 而不抛错。 */
export async function exampleLoadDefaultBrowserState(
  env: NodeJS.ProcessEnv,
): Promise<number | undefined> {
  const path = resolveDefaultBrowserStatePath(env);
  const loaded = await loadBrowserStorageState(path).catch(() => undefined);
  return loaded?.state.cookies?.length;
}
