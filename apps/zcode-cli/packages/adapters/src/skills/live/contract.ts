/**
 * skill-live-catalog 对外契约：进程级 skill 目录快照、会话 view 与读快照的 SkillPort。
 * 监听与重读时机归 live-config-watch；本模块只提供加载器与读快照的端口。
 */
import type { Logger, SkillLoadOutcome, SkillPort, SkillRoot } from "@zcode/contracts";
import type { LivePluginCandidate } from "../../plugins/live-inventory.js";

export interface SkillCatalogSourceOptions {
  /** 不传时取当前用户目录。 */
  homeDirectory?: string;
  workingDirectory: string;
  additionalDirectories?: readonly string[];
  /** 项目配置路径（缺失的也登记）与用户配置路径，与 MCP 配置源同一份。 */
  configPaths: string[];
  userConfigPath?: string;
  pluginStorageRoot: string;
  /** 启动时发现的插件；只使用官方插件根目录。 */
  pluginRoots: LivePluginCandidate[];
  defaultEnabledPlugins?: ReadonlySet<string>;
  /** 随 CLI 内置的 skill 根；不监听。 */
  bundledRoots: readonly SkillRoot[];
  /** 会话期间固定的禁用路径（动态工作流关闭时的内置 skill）。 */
  fixedDisabledPaths?: readonly string[];
  /** 不提供的插件（终端会话没有内联视图宿主时的 visualize）。 */
  excludedPluginIds?: readonly string[];
  logger?: Logger;
}

/** 会话持有的 view：快照只读，多个会话共用同一对象。 */
export interface SkillCatalogSource {
  getSnapshot(): SkillLoadOutcome;
  /** 跳过去抖立即全量重读，等到结果被采纳。 */
  flush(): Promise<void>;
  /** 幂等释放；最后一个 view 释放时关闭 watcher。 */
  close(): void;
}

export interface SkillCatalogSourceRegistry {
  acquire(options: SkillCatalogSourceOptions): Promise<SkillCatalogSource>;
  close(): void;
}

/** 读实时目录的端口：discover 与 currentCatalog 只读内存，loadSkill 只读命中项的正文。 */
export interface CatalogSkillPort extends SkillPort {
  currentCatalog(): SkillLoadOutcome;
  close(): void;
}
