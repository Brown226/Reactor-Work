import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const backend = process.env.MONKEYAI_DEV_BACKEND_URL ?? "http://localhost:8080"
// 模型网关（/v1）与知识库 MCP（/mcp）只挂在 proxy 角色上，生产由 nginx 分流。
// 本地开发不设 MONKEYAI_SERVICE_ROLE 时后端单进程同时提供 /api 与 /v1，
// 三个变量指同一个地址即可；保留独立变量是为了仍能拆分调试。
const gatewayBackend =
  process.env.MONKEYAI_DEV_GATEWAY_URL ?? "http://localhost:8801"
const apiBackend =
  process.env.MONKEYAI_DEV_API_URL ?? "https://work.chaitin.net"

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: { target: "chrome86", cssTarget: "chrome86" },
  server: {
    allowedHosts: [".trycloudflare.com"],
    watch: {
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
    },
    proxy: {
      "^/api/v1/endpoints/connect$": {
        target: apiBackend,
        changeOrigin: true,
        secure: false,
        ws: true,
      },
      "^/api/v1/endpoint-bridge": {
        target: apiBackend,
        changeOrigin: true,
        secure: false,
        ws: true,
      },
      "^/api/v1/endpoints/[^/]+/proxy/": {
        target: apiBackend,
        changeOrigin: true,
        secure: false,
        ws: true,
      },
      "/endpoints": { target: apiBackend, changeOrigin: true, secure: false },
      "/api": { target: apiBackend, changeOrigin: true, secure: false },
      // 桌面端密码登录走 <服务端地址>/auth/login（后端已提供该路径），缺这条代理会 404。
      "/auth": { target: apiBackend, changeOrigin: true, secure: false },
      "/oauth": backend,
      "/mcp": gatewayBackend,
      "/v1": gatewayBackend,
      // control 角色还提供 /v2 前缀（旧 v2 API 兼容），漏了会 404 落到 SPA。
      "/v2": backend,
      "/.well-known/oauth-authorization-server": {
        target: apiBackend,
        changeOrigin: true,
        secure: false,
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
})
