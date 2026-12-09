import { isTrustedServerUrl } from "@/lib/trustedServerOrigin.js";

/**
 * UI 远端图片只允许 HTTPS；失败时由各展示组件回退到本地图标。
 *
 * 例外：企业服务端自己的图标地址。内网部署常见明文 HTTP（无证书），原先一律拒绝会
 * 导致服务端下发的插件图标全部不渲染。这里只放行「已登录服务端 origin」，不放宽到
 * 任意 http（见 trustedServerOrigin.ts 的取舍说明）。
 */
export function isTrustedImageUrl(url: string | undefined): url is string {
  if (typeof url !== "string") return false;
  return url.startsWith("https://") || isTrustedServerUrl(url);
}
