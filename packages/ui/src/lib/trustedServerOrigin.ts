/**
 * 受信远端来源：企业服务端自己的 origin。
 *
 * 为什么需要：客户端原先只允许 https（`isTrustedImageUrl`）与 https/回环 http
 * （zip 下载），这是安全默认。但内网部署常见「无证书的明文 HTTP 服务端」，
 * 于是服务端下发的插件图标不渲染、zip 也装不上——功能直接不可用。
 *
 * 取舍：**只信任已登录的那一台服务端**，不放宽到任意 http。origin 由登录时用户
 * 自己填写的地址决定，服务端换地址必须重新登录，因此这条信任不会随市场内容漂移。
 * 不采用「全局允许 http」——那等于把整条明文防线拆掉。
 *
 * 写入者只有 Root 的策略同步（拿到 `getStatus().serverUrl` 后调用一次）。
 * 读方是纯判定函数，未登录/本地模式 = 空表 = 行为与改动前一致。
 */

/** 当前已登录服务端的 origin（如 `http://10.0.0.5:8080`）；null = 未登录/本地模式。 */
let trustedServerOrigin: string | null = null;

/** 归一化成 origin（协议+主机+端口），非法地址返回 null。 */
function normalizeOrigin(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** 记录已登录服务端地址；传 null/空串表示退出登录或本地模式。 */
export function setTrustedServerOrigin(serverUrl: string | null | undefined): void {
  trustedServerOrigin = normalizeOrigin(serverUrl);
}

/** 当前受信 origin（测试与诊断用）。 */
export function getTrustedServerOrigin(): string | null {
  return trustedServerOrigin;
}

/** 该地址是否指向当前已登录的服务端。 */
export function isTrustedServerUrl(url: string | undefined): boolean {
  if (typeof url !== "string" || !trustedServerOrigin) return false;
  return normalizeOrigin(url) === trustedServerOrigin;
}
