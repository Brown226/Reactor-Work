/**
 * 类型声明：EvoFlow 搬迁过来的 .jsx 页面组件。
 *
 * 这些文件是 EvoFlow 既有实现（JSX，无 TS 类型），本次只做接口适配不重写；
 * 用 d.ts 提供最小类型面，让调用方（index.tsx）有类型可依。
 * 后续若重写为 .tsx，删除本文件即可。
 */
import type { JSX, ReactNode } from "react";

export default function Component(): JSX.Element;

/** 阅读器/引用浮层共用的 Markdown 渲染器（聊天同款 Streamdown 栈）。 */
export function KnowledgeV4Markdown(props: {
  content: string;
  className?: string;
}): JSX.Element;

export function isKnowledgeBinaryOriginal(fileName?: string): boolean;

export function KnowledgeOriginalFilePreview(props: {
  docId: string;
  fileName?: string;
  title?: string;
}): JSX.Element;

export function findOwnedDocByWorkspacePath(
  docs: unknown[],
  path: string,
): Record<string, unknown> | null;

export function KnowledgeV4FileTree(props: Record<string, unknown>): ReactNode;
