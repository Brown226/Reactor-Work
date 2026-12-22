/**
 * upgrade-repair 对外契约：旧版本地数据首次启动迁移的唯一入口。
 * 调用方只依赖这里的类型；具体 SQLite/快照实现封装在模块内部。
 */
export interface UpgradeRepairOptions {
  /** 仅测试与受控启动入口使用；默认取 os.userInfo()。 */
  osUsername?: string;
  /** 仅测试与受控启动入口使用；默认取 os.homedir()。 */
  homeDir?: string;
  /** 严格模式：任何一步失败都向上抛错且不写完成标记，由启动错误页提供重试。 */
  throwOnError?: boolean;
  /** 默认跟随构建发布时间阶段；测试可显式覆盖。 */
  computerControlIncluded?: boolean;
}

export interface UpgradeRepairReport {
  applied: boolean;
  revision: string;
  scope: string;
  backupDir?: string;
  deletedGhostTasks: number;
  archivedDanglingTasks: number;
  mergedLegacyScopes: string[];
  mergedSessions: number;
  mergedMessages: number;
  mergedParts: number;
  mergedTasks: number;
  repairedTasks: number;
  createdTasks: number;
  normalizedTaskMetas: number;
  restoredSnapshotTasks: number;
  unarchivedRecoveredTasks: number;
  rewroteSettings: boolean;
  cleanedPluginState: boolean;
  warnings: string[];
}

export interface UpgradeRepairContract {
  /**
   * 对当前作用域执行一次幂等升级迁移；已写当前 revision 完成标记时直接返回 applied=false。
   * 有旧数据时先备份再合并、修复、归档；失败不写完成标记，严格模式抛错供启动门禁重试。
   */
  runUpgradeRepairForCurrentScope(options?: UpgradeRepairOptions): UpgradeRepairReport;
  /** 每次 Host 启动清理上次异常退出遗留的纯预留空壳任务行；失败只记日志返回 0。 */
  cleanupOrphanTaskReservations(): number;
}
