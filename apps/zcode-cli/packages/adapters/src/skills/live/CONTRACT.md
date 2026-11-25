# skill-live-catalog

完整规格见 `docs/specs/skills-live-catalog.md`。

意图：打开的会话跟随磁盘 skill 目录变化，同时模型请求每步只读内存快照；监听数量与 skill 数、插件数无关。

不变量：

- 唯一事实是进程级条目里的 `SkillLoadOutcome`；加载器每次全量读取，只有结果被采纳时才 commit。
- 同一加载器输入的会话共用一个条目；复用时先 flush，最后一个 view 释放时关闭 watcher。
- `discoverSkills` 与 `currentCatalog` 只读快照；`loadSkill` 只读命中项正文，未命中或文件已删除时 flush 一次再判定。
- 插件 skill 读正文前重跑插件根扫描规则；根、skill 目录或 `SKILL.md` 是链接时按未命中处理。
- 列表增量、metadata 持久化与 compact 由 core 的 `skills/listing.ts` 负责，本模块不写历史。
