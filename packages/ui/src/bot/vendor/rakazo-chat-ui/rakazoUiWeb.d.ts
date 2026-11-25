/**
 * `rakazoUiWeb.jsx` 的类型声明。
 *
 * 该文件是 Reactor 侧的最小实现（覆盖上游 `@rakazo/ui-web` 的两个消费点），保持
 * `.jsx` 是为了与 vendor 目录里其它上游文件同构；tsconfig 未开 `allowJs`，所以需要
 * 这份同名声明让 `markdown.web.tsx` / `markdown-table.tsx` 的具名导入有类型。
 *
 * 注意：上游调用点会把 `ref` / `showCloseButton` / `initialFocus` 之类透传给 Reactor
 * 的 Dialog 原语，所以这里的组件 props 一律留开放签名，不做窄化——否则每次上游升级
 * 多传一个透传属性就要改这份声明。
 */
import type { ReactNode, Ref } from "react";

/** 透传给底层组件的开放 props（含 React 19 允许的 `ref` 作为普通 prop）。 */
type LooseProps = {
  children?: ReactNode;
  ref?: Ref<unknown>;
  /** 上游的 Dialog / CopyTextFallback 都按受控用法传这两个，显式声明才能推断回调参数。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  text?: string | null;
  label?: string;
  [key: string]: unknown;
};

export declare function writeClipboard(
  text: string,
  isCurrent?: () => boolean,
): Promise<boolean>;

export declare function useCopyText(): [
  copied: boolean,
  copy: (text: string) => Promise<boolean>,
  failed: boolean,
  reset: () => void,
  failedText: string,
];

export declare function AlertDialog(props: LooseProps): ReactNode;
export declare function AlertDialogContent(props: LooseProps): ReactNode;
export declare function AlertDialogHeader(props: LooseProps): ReactNode;
export declare function AlertDialogTitle(props: LooseProps): ReactNode;
export declare function AlertDialogDescription(props: LooseProps): ReactNode;
export declare function AlertDialogFooter(props: LooseProps): ReactNode;
export declare function AlertDialogAction(props: LooseProps): ReactNode;
export declare function AlertDialogCancel(props: LooseProps): ReactNode;

/** 复制失败时把文本原样显示出来；调用点会多传 open/onOpenChange/label，这里一并接受。 */
export declare function CopyTextFallback(
  props: LooseProps & { text?: string | null },
): ReactNode;

export declare const Dialog: (props: LooseProps) => ReactNode;
export declare const DialogContent: (props: LooseProps) => ReactNode;
export declare const DialogTitle: (props: LooseProps) => ReactNode;
export declare function DialogClose(props: LooseProps): ReactNode;
