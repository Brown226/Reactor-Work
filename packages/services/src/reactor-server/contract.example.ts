/**
 * reactor-server 标准调用示例：登录 → 创建 model:invoke 密钥 → 拉模型目录。
 */
import type { ServerV2DesktopContract } from "./contract.js";

export async function exampleServerV2Login(
  contract: ServerV2DesktopContract,
  serverUrl: string,
  openExternal: (url: string) => Promise<void> | void,
): Promise<void> {
  const tokens = await contract.login({ serverUrl, openExternal });
  const profile = await contract.profile(tokens.accessToken);
  const catalog = await contract.models(tokens.accessToken);
  await contract.createModelKey(tokens.accessToken, `${profile.name} / Desktop`);
  if (catalog.total_count === 0) {
    throw new Error("企业模型目录为空，请管理员先配置模型");
  }
}
