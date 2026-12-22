# 旧版本地数据首次启动迁移

## 规则

桌面本地 Host 在数据库准备（tasks-index 与 session db 迁移）完成后、服务装配前，以严格模式执行一次 `runUpgradeRepairForCurrentScope`。当前作用域写 `v2/upgrade-repair.json` 完成标记（revision `1.5.6-repair-2`），重复启动直接跳过；有旧数据时先备份目标库到 `v2/upgrade-backups/<revision>/`，失败不写标记并抛错停在启动错误页，用户重试时从未完成步骤继续。

迁移把旧版全局 `.reactor`（1.5.0 路径丢失）以及确认属于当前用户的旧 `users/<scope>` 数据合并进当前作用域：`tasks-index.sqlite` 按公共列 `INSERT OR IGNORE`，会话库合并 `session / message / part / session_entry / session_input` 等关联表且不复活 `time_deleted` 会话；旧 `v2/sessions`、`.zcode/v2/sessions`、`.zcode-bak/v2/sessions` 快照按现有 restore 逻辑重建 session/message/part。旧作用域仅在目录名匹配当前 OS 用户名、工作区路径位于当前用户目录，或与当前设置/工作区有交集且不含其他用户目录时认领，不扫全量 `users/*`。

会话合并后回填任务 `meta_json.taskId`、标题、时间、`provider=glm`、`cli_*` 字段，为缺失索引的顶层交互会话补任务，清理纯预留空壳行，归档仍无会话且无快照的旧任务；旧 draft 恢复态改到 `workspace/default` 并清理 V1.5 阶段废弃的 `computer-use` 插件启用项与缓存，保留其他配置。上一版 `1.5.6-repair-1` 误归档且本次已有真实会话的任务，按 repair-1 备份对账恢复。

## 验收

- 旧工作电脑夹具：全局/旧作用域任务与会话合并、快照恢复、空壳清理、不可恢复任务归档、draft 与插件状态清理、重复启动跳过。
- 同事电脑旧用户名作用域在 UID 作用域无数据时整套迁入，原文件保留。
- 全新安装无旧数据不备份、不建库，只写完成标记。
- 旧库损坏严格失败不写标记、保留首次备份，修复后重试成功。
- 当前用户作用域之外的数据不合并；源库逻辑删除会话不复活。
