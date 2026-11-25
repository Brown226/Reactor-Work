/**
 * skill-live-catalog 标准调用示例：bootstrap 创建会话级端口，runtime 每个普通输入读快照。
 */
import { createSkillCatalogSource, createCatalogSkillPort } from "./catalog.js";
import type { SkillCatalogSourceOptions } from "./contract.js";

export async function exampleSkillLiveCatalog(options: SkillCatalogSourceOptions) {
  const source = await createSkillCatalogSource(options);
  const port = createCatalogSkillPort(source);
  // runtime 每次普通输入准备时读内存快照，不扫描目录。
  const outcome = port.currentCatalog();
  // 最后一个会话释放时关闭 watcher。
  port.close();
  return outcome;
}
