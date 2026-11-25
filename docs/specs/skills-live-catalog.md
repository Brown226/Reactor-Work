# Skill 实时目录

## 目标

打开的会话跟随 skill 目录的变化：新建、删除、改名的 skill，插件启用、停用、安装、卸载，以及设置页
禁用 skill，都在下一次普通模型请求生效，不需要新会话。

唯一事实是 CLI 进程内的 skill 目录快照（`SkillLoadOutcome`）。文件监听只更新快照；模型请求的每个
step 只读内存，不扫描目录、不读 SKILL.md。模型可见的列表只追加增量，prompt 前缀保持字节稳定。

## 分层与状态所有者

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 监听原语 | `apps/zcode-cli/packages/adapters/src/watch` | 进程级条目、锚点监听、300ms 尾部去抖、绑定截止时间与失败上限 |
| 插件/配置读取 | `apps/zcode-cli/packages/adapters/src/plugins/live-inventory.ts` | 配置合并、插件候选、启用判定与监听收窄 |
| Skill 目录 | `apps/zcode-cli/packages/adapters/src/skills/catalog.ts` | 全量读取快照、按名加载正文、flush |
| 列表增量 | `apps/zcode-cli/packages/core/src/skills/listing.ts` | 回放已发指纹，只追加新行 |
| 会话接线 | core runtime / bootstrap | 普通输入准备时读快照；metadata 持久化增量 |

## 时序

```mermaid
sequenceDiagram
  participant FS as 文件系统
  participant E as 进程级目录条目
  participant R as 会话 Runtime
  participant H as 有效历史
  participant T as Skill tool
  FS->>E: 根目录或提交点事件
  E->>E: 300 ms 尾部去抖 → 全量重读 → 采纳
  R->>E: 普通输入准备时读快照（内存）
  R->>H: 回放已发指纹，计算新行
  opt 有新行
    R->>H: 先持久化，再提交 skills_listing
  end
  T->>E: 按名查快照
  alt 未命中或文件已删除
    T->>E: flush 后重查
  end
```

## 监听范围

- 监听数量与 skill 数、插件数无关：chokidar depth 0，每个锚点一个 watcher。
- 监听：用户/项目/附加目录/`skills.roots` 的 skill 根目录（只看直接子目录）、根目录下的
  `SKILL.md`、用户与项目配置文件、`installed_plugins.json`、官方 bundled 分片。
- 不监听：已有 skill 的 `SKILL.md`、还没有 `SKILL.md` 的子目录、插件目录、内置 skill 目录。
- 缺失路径只在边界内向上找锚点：用户根以 `~/.zcode`、`~/.agents` 为边界，项目根以 worktree 根
  为边界，附加目录与 `skills.roots` 以自身为边界。
- 绑定超时断路器：一次绑定共用 1 秒截止时间；超时锚点停止监听并记一条 warn，配置内容仍由全量
  读盘决定。
- watcher 失败上限：同一锚点、同一身份失败两次即停止监听；稳定后收到有效事件才清零。

## 列表与持久化

- source 仍为 `skills_listing`；每行按完整格式计算短 sha256 指纹。
- metadata 为 `{ source, skillsListingDelta: { names, fingerprints } }`，两个数组等长。
- 从有效历史回放已发指纹；新增或内容变化的行才追加；删除不发通知。
- 先持久化再提交历史；失败不计入已发集合。
- 冷恢复、fork、rewind 不改写已恢复的列表；没有 delta 的旧记录下次请求补一次完整列表。
- compact 保留段为空时补完整列表，部分保留时只补缺失行。

## 与 Skill tool 的边界

- 名称解析只查会话快照（`name` / `qualifiedName`）。
- 未命中或命中项文件已删除时 flush 一次再查，仍未命中抛 `SkillNotFoundError`。
- 插件 skill 读取正文前，对插件根重跑扫描规则；根、skill 目录或 `SKILL.md` 是链接时按未命中处理。
- 调用被取消时不在 flush 前后继续读盘。

## 验收

| ID | 断言 |
| --- | --- |
| SLC-01 | 新建 skill 目录后下一次普通请求只追加这一行；已发列表不改写 |
| SLC-02 | 修改已有 skill 的描述后重发该行；删除不发通知，按名调用返回 Unknown skill |
| SLC-03 | 插件启用/停用/安装/卸载后下一次请求生效；禁用插件的新 skill 不进入列表 |
| SLC-04 | 根目录不存在时只在边界内找锚点；绑定超时/失败上限按契约停止监听且 flush 仍可读最新内容 |
| SLC-05 | 冷恢复、fork、rewind 不改写已恢复列表；旧记录补一次完整列表 |
| SLC-06 | compact 保留段为空补完整列表，部分保留只补缺失行 |
| SLC-07 | 工具表没有 `Skill` 时不发列表；subagent 按启动时快照过滤 |
| SLC-08 | Desktop E2E：`conversation-session-plugin-skill-live-catalog` |
