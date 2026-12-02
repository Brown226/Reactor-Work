import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const backend = process.env.MONKEYAI_DEV_BACKEND_URL ?? "http://localhost:8080"
// 模型网关（/v1）与知识库 MCP（/mcp）只挂在 proxy 角色上，生产由 nginx 分流。
// 本地拆分部署时二者与 control 不同端口，必须单独指向，否则 /v1 会 404。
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
      "/oauth": backend,
      "/mcp": gatewayBackend,
      "/v1": gatewayBackend,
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
