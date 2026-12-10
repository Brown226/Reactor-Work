/**
 * 专家头像：优先渲染服务端下发的图片，缺图或加载失败回落到 emoji/首字。
 *
 * 尺寸与圆角由调用方给（卡片 48px、详情 80px），这里只负责兜底与裁切。
 */
import { useState } from "react";
import type { ServerAgentDefinition } from "@zcode/shared";
import { cn } from "@/components/lib/utils.js";

export function ExpertAvatar({
  agent,
  className,
  textClassName,
}: {
  agent: ServerAgentDefinition;
  className?: string;
  textClassName?: string;
}) {
  const [failed, setFailed] = useState(false);
  const url = agent.avatarUrl?.trim();
  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        aria-hidden="true"
        className={cn("shrink-0 rounded-xl bg-surface object-cover", className)}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-xl bg-surface text-ui-lg text-foreground-subtle ring-1 ring-border",
        className,
        textClassName,
      )}
    >
      {agent.emoji || agent.title.slice(0, 1)}
    </span>
  );
}
