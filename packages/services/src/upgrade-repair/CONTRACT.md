# upgrade-repair

旧版本地数据首次启动迁移模块：解决升级后历史会话不可见、有索引无会话、旧 draft 恢复锁死 Composer、废弃电脑控制配置残留。

不变量：

- 只处理当前作用域；旧 `users/<scope>` 只有在目录名匹配当前 OS 用户名或工作区路径证据（当前用户目录 / 与当前设置和工作区有交集且不含其他用户目录）成立时才合并，不扫全量 `users/*`。
- 源数据只读；修改目标库前先备份到当前作用域 `v2/upgrade-backups/<revision>/`，重试不覆盖首次备份。
- 合并按目标表现有公共列 `INSERT OR IGNORE`，目标已有行不覆盖；会话库不复活源库中 `time_deleted` 的会话。
- 会话恢复后回填或创建任务索引，真实无会话且无快照的活跃任务归档、空壳预留行删除。
- 只有所有步骤成功才写 `upgrade-repair.json`；带失败不写标记，严格模式抛错交由 Host 启动门禁错误页与重试。

与其它模块的交集：

- Host 启动准备门禁（`packages/desktop/src/host/database-startup/hostDatabaseStartup.ts`）在会话库准备之后、服务装配之前以严格模式调用。
- `@zcode/services/storage-startup` 是 Desktop Host 唯一导入入口；`userDataScope.ts` 负责旧兼容导出。
