# workspace-plugin-declaration

项目目录插件的声明摘要与发现准入。规格：[docs/specs/workspace-plugin-dir-trust.md](../../../../../docs/specs/workspace-plugin-dir-trust.md)。

- 层：`adapters`。
- 公开入口：`index.ts`、`contract.ts`。
- 依赖：`zcode-cli`（插件 manifest 解析、Hook 声明路径与路径校验）。
- 不执行插件代码；只读 manifest、`hooks/hooks.json`、`.mcp.json` 及 manifest 里以路径引用的声明文件。

改动 `requires` 时同步更新 `architecture-policy.yaml`（检查器会校验两者一致）。
