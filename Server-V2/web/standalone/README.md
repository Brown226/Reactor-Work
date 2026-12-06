# Server-V2 管理台精简镜像（admin 自带 ingress）

把官方 compose 里的 `admin`（静态前端）和 `nginx`（ingress 反代）合成一个镜像，
用于 **5 容器精简部署**：

```text
db(pgvector) + rustfs + backend(control) + proxy + admin
```

`migrate` 是一次性任务，执行完即退；`anydoc` 是可选文档解析服务，不需要导入
Office/PDF 时不用起。

## 构建

先构建前端产物，再用本目录的 Dockerfile 打镜像（构建上下文是 `Server-V2/web`）：

```bash
cd Server-V2/web
pnpm build
docker build -f standalone/Dockerfile -t reactor-v2-admin:<version> .
```

## 运行

```bash
docker run -d \
  --name reactor-v2-admin \
  --restart unless-stopped \
  --network reactor-v2 \
  -p 127.0.0.1:8080:8080 \
  reactor-v2-admin:<version>
```

默认上游：

- `CONTROL_UPSTREAM=reactor-v2-control:8080`
- `PROXY_UPSTREAM=reactor-v2-proxy:8080`

换环境时用 `-e` 覆盖，例如官方 compose 命名：

```bash
-e CONTROL_UPSTREAM=backend:8080 -e PROXY_UPSTREAM=proxy:8080
```

## 路由

| 路径 | 去向 |
|---|---|
| `/api/`、`/oauth/`、`/v2/` | control |
| `/v1/`、`/mcp/`、`/preview/`、`/endpoints/` | proxy |
| `/api/v1/endpoint-bridge`、`/api/v1/endpoints/*/proxy/` | proxy（带 WebSocket Upgrade） |
| `/healthz` | `ok` |
| 其它 | SPA `index.html`；静态资源 1 年缓存 |

上游通过 Docker 内置 DNS（`127.0.0.11`）在请求时解析，容器一起重启时 nginx 不会
因为上游未就绪而启动失败。
