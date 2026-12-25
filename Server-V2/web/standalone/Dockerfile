# Server-V2 管理台「精简可用」镜像：静态前端 + 同源 API 反代（自带 ingress）。
#
# 与官方 compose 的 admin + nginx 两个容器等价，但合成一个，适合 5 容器精简部署：
#   db / rustfs / backend(control) / proxy / admin
#
# 构建（上下文必须是 Server-V2/web，才能拿到 dist）：
#   docker build -f standalone/Dockerfile -t reactor-v2-admin:1.5.12 .
#
# 上游默认按本仓当前部署命名；换环境时用环境变量覆盖：
#   -e CONTROL_UPSTREAM=backend:8080 -e PROXY_UPSTREAM=proxy:8080
FROM nginx:alpine

ENV CONTROL_UPSTREAM=reactor-v2-control:8080 \
    PROXY_UPSTREAM=reactor-v2-proxy:8080

# nginx 官方 entrypoint 会对 /etc/nginx/templates/*.template 做 envsubst，
# 只替换已定义的环境变量，所以配置里的 $http_host 等运行时变量不会被误替换。
COPY standalone/nginx.conf.template /etc/nginx/templates/standalone.conf.template
RUN rm -f /etc/nginx/conf.d/default.conf

COPY dist /usr/share/nginx/html

EXPOSE 8080
