# Reactor Web 复用 Server-V2 适配层

> 状态：已实施并完成本机切换验证。

## 1. 边界

- `reactor-web` 继续提供浏览器入口、每用户 worker 与 `/data` 持久卷。
- Web worker 复用桌面端 `ServerV2Service`，模型、技能、专家、策略、审计与用量全部走 Server-V2 原生 API，不再补旧 `/me/skills`、`/me/agents` 协议。
- Server-V2 `control` 提供身份与资源 API；`proxy` 提供模型执行 API。

## 2. 登录与状态

```text
浏览器登录
  → Web 网关 POST /api/auth/login
  → V2 /auth/login 校验账号密码，签发 Web 授权族
  → Web worker 用同一凭据调用 loginWithPassword
  → worker 保存 V2 token、读取 /api/v1/me、创建 model:invoke API Key
  → worker 复用 ServerV2Service 同步模型、技能、专家、策略
  → 网关创建 zcode_web_session Cookie
```

- 旧 Web `uid` 只作为工作区标识；V2 资源授权仍使用 V2 用户 UUID。
- `webUidFromPasswordLogin` 保证 worker 对外身份继续使用旧 `uid`。
- Web worker 的模型网关由 `REACTOR_GATEWAY_URL` 指向独立 proxy；桌面端继续使用服务端目录下发的网关地址。
- worker 沙箱首次创建时生成独立 `credential-secret`；已有凭据数据不会被重置密钥。

## 3. 部署

- Web、control、proxy 位于 `reactor-v2` 网络。
- control 暴露 `127.0.0.1:8800`，proxy 暴露 `127.0.0.1:8801`，Web 保持 `3030`。
- PostgreSQL、RustFS、Web `/data` 以及全部旧数据卷保留。
- 旧 5 个服务容器已删除；`reactor-web-legacy` 停止保留用于回滚。

## 4. 验收结果

1. V2 `/auth/login`、原生 `/api/v1/me` 与 refresh 回归通过。
2. Web 正式容器 `POST /api/auth/login` 与 `GET /api/auth/session` 返回同一 `uid`。
3. worker 登录成功，模型目录同步无 revision 冲突，模型 API Key 正常创建。
4. 原生模型、技能、专家、策略接口分别返回 3、10、2 条目录数据与有效策略。
