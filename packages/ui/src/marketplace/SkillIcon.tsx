/**
 * 技能卡片/详情弹层的图标。
 *
 * 服务端 `curation.icon` 有两种合法形态：
 *   - 短文本（emoji 或首字，≤4 个码点）——直接当文本渲染；
 *   - 服务端图标地址（`<origin>/api/v1/skill-market/icons/{id}`）——按图片渲染。
 *
 * 图片地址只放行「已登录服务端 origin」与 https（`isTrustedImageUrl`），
 * 内网明文 HTTP 服务端由 `trustedServerOrigin` 覆盖；加载失败回落到首字，
 * 不让破图出现在市场里。
 *
 * 第三种情况必须挡住：服务端数据里出现过 `25e233e9` 这类 8 位十六进制串
 * （后台误填 / 导入残留）。按老逻辑它「≤8 字符」，会被当成文字图标原样渲染，
 * 卡片左上角于是显示一串乱码。这里把「长 id 形态」判为无效，回落到标题首字。
 */
import { useState } from "react";
import { resolveServerAssetUrl } from "@/lib/serverAssetUrl.js";
import { isTrustedImageUrl } from "@/lib/trustedImageUrl.js";

/** 文本图标允许的最大码点数：emoji + 变体选择符最多 3-4 个。 */
const MAX_TEXT_ICON_POINTS = 4;

export interface SkillIconProps {
  icon: string | null | undefined;
  title: string;
  className?: string;
  /** 文本形态的字号类（图片形态不用）。 */
  textClassName?: string;
}

/** 判断 icon 是否应按图片渲染（受信 URL 才算）。 */
export function isSkillIconImage(icon: string | null | undefined): icon is string {
  return isTrustedImageUrl(icon ?? undefined);
}

/**
 * 把服务端图标地址收敛到「已登录服务端 origin」。
 *
 * 具体原因与白名单见 `lib/serverAssetUrl.ts`：服务端用 PUBLIC_URL（常是管理台端口）
 * 拼绝对地址，与客户端信任的 API origin 不同就会被拒绝，`<img>` 不渲染，
 * 退回显示 URL 文本（卡片里那串 UUID 片段就是这么来的）。
 */
export function resolveSkillIconUrl(icon: string | null | undefined): string | null {
  return resolveServerAssetUrl(icon);
}

/**
 * 判断 icon 是否是可读的短文本（emoji / 单字）。
 *
 * 纯十六进制或带连字符的长 id 一律视为无效：它们看起来像图标占位符，
 * 渲染出来只会是乱码；标题首字至少能让人认出是哪个技能。
 */
function isUsableTextIcon(icon: string): boolean {
  const trimmed = icon.trim();
  if (!trimmed) return false;
  if (/^[0-9a-f]{6,}$/i.test(trimmed)) return false;
  if (/^[0-9a-f][0-9a-f-]{10,}$/i.test(trimmed)) return false;
  return [...trimmed].length <= MAX_TEXT_ICON_POINTS;
}

export function SkillIcon({ icon, title, className, textClassName }: SkillIconProps) {
  const [failed, setFailed] = useState(false);
  const fallback = title.trim().slice(0, 1) || "?";
  const imageUrl = resolveSkillIconUrl(icon);
  if (isSkillIconImage(imageUrl) && !failed) {
    return (
      <img
        src={imageUrl}
        alt=""
        aria-hidden="true"
        className={className}
        onError={() => setFailed(true)}
      />
    );
  }
  const text = !failed && icon && isUsableTextIcon(icon) ? icon.trim() : fallback;
  return <span className={textClassName}>{text}</span>;
}
