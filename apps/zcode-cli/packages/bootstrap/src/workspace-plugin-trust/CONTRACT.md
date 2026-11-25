# workspace-plugin-trust

项目目录插件信任记录的唯一 owner。规格：[docs/specs/workspace-plugin-dir-trust.md](../../../../../docs/specs/workspace-plugin-dir-trust.md)。

- 层：`adapters`。
- 公开入口：`index.ts`、`contract.ts`。
- 存储：与 Hook 信任同目录的 `workspace-plugin-trust-v1.json`，文件锁 + 原子写；损坏时 fail closed。
- 信任键：Hook 信任 identity + 插件根相对路径 + 声明摘要；信任写入前重读声明，摘要不一致拒绝。

改动 `requires` 时同步更新 `architecture-policy.yaml`（检查器会校验两者一致）。
