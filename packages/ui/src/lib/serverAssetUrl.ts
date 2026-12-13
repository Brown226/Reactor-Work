/**
 * 服务端公开静态资源的地址收敛。
 *
 * 背景：服务端下发图标时用 `PUBLIC_URL` 拼绝对地址（内网部署常配成管理台 origin，
 * 例如 :5173），而客户端信任的只有登录时填写的 API origin（例如 :8083）。
 * 两个端口不一致时 `isTrustedImageUrl` 会拒绝，`<img>` 不渲染，卡片只能显示兜底图标
 * 或把 URL 当文字渲染。
 *
 * 这些端点是**免登录的公开资源**，换 origin 不影响鉴权，因此这里按路径白名单
 * 把 origin 重写成客户端信任的那一台；其它远端地址原样返回，继续交给 https 白名单判定。
 */

import { getTrustedServerOrigin } from "./trustedServerOrigin.js";

/** 服务端公开图标端点（技能图标 / 插件市场图标）。 */
const PUBLIC_ASSET_PATHS = [
  "/api/v1/skill-market/icons/",
  "/api/v1/plugin-marketplace/icons/",
] as const;

/**
 * 把受管资源地址收敛到已登录服务端 origin。
 *
 * - 非白名单地址：原样返回（包括 https CDN、data URI）。
 * - 白名单地址：只保留 path + query，origin 换成受信 origin；未登录时原样返回。
 */
export function resolveServerAssetUrl(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, "http://placeholder.invalid");
  } catch {
    return raw;
  }
  if (!PUBLIC_ASSET_PATHS.some((prefix) => parsed.pathname.startsWith(prefix))) return raw;
  const origin = getTrustedServerOrigin();
  if (!origin) return raw;
  return `${origin}${parsed.pathname}${parsed.search}`;
}
