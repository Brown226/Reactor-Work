/**
 * 技能卡片/详情弹层的图标。
 *
 * 服务端 `curation.icon` 有两种合法形态：
 *   - 短文本（emoji 或首字，≤8 字符）——直接当文本渲染；
 *   - 服务端图标地址（`<origin>/api/v1/skill-market/icons/{id}`）——按图片渲染。
 *
 * 图片地址只放行「已登录服务端 origin」与 https（`isTrustedImageUrl`），
 * 内网明文 HTTP 服务端由 `trustedServerOrigin` 覆盖；加载失败回落到首字，
 * 不让破图出现在市场里。
 */
import { useState } from "react";
import { isTrustedImageUrl } from "@/lib/trustedImageUrl.js";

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

export function SkillIcon({ icon, title, className, textClassName }: SkillIconProps) {
  const [failed, setFailed] = useState(false);
  const fallback = title.slice(0, 1);
  if (isSkillIconImage(icon) && !failed) {
    return (
      <img
        src={icon}
        alt=""
        aria-hidden="true"
        className={className}
        onError={() => setFailed(true)}
      />
    );
  }
  return <span className={textClassName}>{failed ? fallback : icon || fallback}</span>;
}
