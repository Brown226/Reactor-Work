# kbcollab

Reactor 知识库协作模块：广场、发布/下架审核、加入申请、成员列表与成员增删。

## 边界

- 知识库事实和内容仍由 `internal/kb` 维护。
- 访问权限只写 `resource_access_grants`。成员、申请批准和离开都通过
  `resource.Grants` / `resource.SaveKbGrants`，不新增成员表。
- 标签只通过 `resource.Tags` 读取 `resource_tags`。
- 本模块只拥有 `reactor_kb_publications` 与
  `reactor_kb_join_applications` 两张协作表。

## 接入

模块实现 `extension.Module`。正式集成时在 control 角色的 Reactor 模块列表中注册
`reactorkbcollab.New()`，路由会自动落在 `/api/admin/v1` 和 `/api/v1`。本任务按约束
没有修改 `cmd/server/main.go`。

## 测试

```bash
cd Server-V2/backend
MONKEYAI_TEST_DATABASE_URL=... go test ./reactor/kbcollab/...
```

数据库测试会在独立 schema 中执行全部 up 迁移，并验证迁移回滚、重复申请、
越权审核、批准后可读、拒绝/离开后不可读以及并发重复审批。

