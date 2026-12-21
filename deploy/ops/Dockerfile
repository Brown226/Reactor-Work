# Reactor 运维台镜像（reactor-ops）
#
# 基于交付用的 reactor-web 镜像，额外装宿主机运维需要的命令行工具：
# docker CLI（通过挂载宿主 /var/run/docker.sock 管容器）、进程/网络/文件排障工具。
#
# ⚠ 该镜像刻意以最高权限运行（privileged + pid:host + 宿主 / 挂载 + docker.sock），
# 只允许平台管理员登录（REACTOR_WEB_ADMIN_ONLY=1）。不要用它跑普通用户流量。
#
# 构建：docker build -t reactor-ops:v<version> deploy/ops
# 基础镜像默认 reactor-web:v<version>，可用 --build-arg BASE_IMAGE=... 覆盖。
ARG BASE_IMAGE=reactor-web:v1.5.0
FROM ${BASE_IMAGE}

USER root

# docker.io 提供 docker CLI（容器内只作客户端，daemon 仍跑在宿主机）；
# procps/iproute2/lsof 用于看进程、端口、句柄——磁盘爆满排查的常用组合。
# p7zip-full/jq 基础镜像已有，不重复。
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       docker.io procps iproute2 lsof less nano \
    && rm -rf /var/lib/apt/lists/*

# 运维台的默认工作区是宿主根（挂载到 /host），agent 一进来就在服务器视角。
ENV ZCODE_SERVER_WORKSPACE=/host \
    REACTOR_WEB_ADMIN_ONLY=1 \
    REACTOR_WEB_PRIVILEGED=1 \
    ZCODE_WEB_USER_SANDBOX=0 \
    PORT=3040

EXPOSE 3040
# 首次启动且没有旧凭据数据时，自动生成运维台 root 工作区的 credential-secret；
# 特权模式（REACTOR_WEB_PRIVILEGED=1）不经过普通用户沙箱初始化，缺这个文件会导致登录 502。
RUN printf '%s\n' \
      '#!/bin/sh' \
      'set -e' \
      'CRED_DIR="${ZCODE_DATA_BASE_DIR:-/data}/.reactor/v2"' \
      'mkdir -p "$CRED_DIR"' \
      'if [ ! -s "$CRED_DIR/credential-secret" ] && [ ! -s "$CRED_DIR/credentials.json" ]; then' \
      '  umask 077' \
      '  head -c 32 /dev/urandom > "$CRED_DIR/credential-secret"' \
      '  chmod 600 "$CRED_DIR/credential-secret"' \
      'fi' \
      'exec "$@"' \
      > /usr/local/bin/reactor-ops-entrypoint.sh \
    && chmod +x /usr/local/bin/reactor-ops-entrypoint.sh

ENTRYPOINT ["/usr/local/bin/reactor-ops-entrypoint.sh"]
CMD ["node", "/app/server-dist/entry-http.js"]
