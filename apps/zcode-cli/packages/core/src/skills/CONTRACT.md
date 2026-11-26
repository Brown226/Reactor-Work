# skill-live-catalog（core）

完整规格见 `docs/specs/skills-live-catalog.md`。

意图：把实时目录快照投影成只追加的 `skills_listing` 公告，并持久化已发指纹；不做 IO，不拥有目录。

不变量：

- 指纹按完整一行计算，不受预算降级影响；两行完全相同只公告一次。
- 从有效历史回放 `skillsListingDelta.fingerprints`；删除不发通知，内容变化重发该行。
- 没有 `Skill` 工具时不发列表；旧记录没有 delta 时下一次请求补一次完整列表。
- metadata 写入前先持久化，成功后才提交历史；失败不计入已发集合。
