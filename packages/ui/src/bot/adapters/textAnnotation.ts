/**
 * [本地定制] 选中标注 —— 移植自上游 DS-Bot v0.3.8 `src/client/text-annotation.js`
 * （#1367 / #1649）。
 *
 * 上游把 Quote / Annotate 两颗药丸挂在 DSH 自己的文本选择交互上（宿主拥有
 * selection 的准入与绘制）。Reactor 没有这层，这里改成：
 *
 * - 监听聊天流（`[data-chat-flow]`）里的选区变化；
 * - 在选区上方浮出一颗 Quote / Annotate 药丸；
 * - Quote 把选中文本以 Markdown 引用形式插进 composer；
 * - Annotate 打开一个小编辑器，确认后把「引用 + 标注」插进 composer。
 *
 * 插入通过 `composerRegistry` 完成：Composer 挂载时登记一个 `insertQuote`，
 * 卸载时注销。这样标注模块不需要知道 composer 的内部 state，也不引入第二份草稿。
 */
import { createElement as h, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "./i18nText.js";

/** 把文本转成 Markdown 引用块。 */
export const quoteMarkdown = (text: string): string =>
  text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const withAnnotation = (text: string, annotation: string): string =>
  annotation.trim() ? `${text}\n\n${annotation.trim()}` : text;

/**
 * 引用 + 可选标注，最终插进 composer 的文本。
 *
 * Bugfix：只能把**选中文字**变成引用块，标注是用户自己写的话，不能一起加 `>`。
 * 早期写成 `quoteMarkdown(withAnnotation(...))` 会把标注也变成引用，
 * 发出去像「引用了一段自己没引用过的话」。
 */
export const annotatedMessage = (text: string, annotation: string): string =>
  withAnnotation(quoteMarkdown(text), annotation);

/**
 * 每个会话一个插入函数。Composer 挂载时登记，卸载时注销。
 * 之所以按会话分：群聊里多个 composer 可能同时存在（成员各自的话题），
 * 选中标注必须插回「选中文字所属的那个」输入框。
 */
const composers = new Map<string, (text: string) => void>();

export function registerComposer(
  sessionId: string,
  insertQuote: (text: string) => void,
): () => void {
  composers.set(sessionId, insertQuote);
  return () => {
    if (composers.get(sessionId) === insertQuote) composers.delete(sessionId);
  };
}

function insertFor(sessionId: string, text: string): boolean {
  const insert = composers.get(sessionId);
  if (typeof insert !== "function") return false;
  insert(text);
  return true;
}

/** 选区内可见文本，或 null。 */
function selectedText(): string | null {
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed) return null;
  const text = selection.toString().trim();
  return text === "" ? null : text;
}

/** 选区是否落在聊天流里（不是侧栏、不是输入框）。 */
function selectionInFlow(flow: Element): boolean {
  const selection = window.getSelection?.();
  if (!selection || selection.rangeCount === 0) return false;
  const node = selection.getRangeAt(0).commonAncestorContainer;
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!element) return false;
  // 输入框自己的选区由浏览器处理，不抢。
  if (element.closest("input,textarea,[contenteditable=true]")) return false;
  return flow.contains(element);
}

/** 选区上方的落点；拿不到矩形时退回视口中间偏上。 */
function placeOf(selection: Selection): { left: number; top: number } | null {
  try {
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return {
      left: Math.round(Math.min(Math.max(rect.left + rect.width / 2, 96), window.innerWidth - 96)),
      top: Math.round(rect.top - 8),
    };
  } catch {
    return null;
  }
}

/**
 * 聊天流上的选中标注入口。挂在 ChatFlow 里（`[data-chat-flow]` 的父层即可）。
 */
export function SelectionAnnotator({
  sessionId,
  flowRef,
}: {
  sessionId: string;
  flowRef: { current: HTMLElement | null };
}) {
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null);
  const [excerpt, setExcerpt] = useState<string | null>(null);
  const [annotation, setAnnotation] = useState("");
  const [closing, setClosing] = useState(false);
  const field = useRef(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reset = useCallback(() => {
    setSpot(null);
    setExcerpt(null);
    setAnnotation("");
    setClosing(false);
    window.getSelection?.()?.removeAllRanges?.();
  }, []);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    const flow = flowRef.current;
    if (!flow) return undefined;
    const read = () => {
      // 编辑器开着时不重算：用户正在写标注，选区可能已经跑到 textarea 里。
      if (excerpt !== null) return;
      if (!selectionInFlow(flow)) {
        setSpot(null);
        return;
      }
      const selection = window.getSelection();
      const place = selection ? placeOf(selection) : null;
      setSpot(place);
    };
    const schedule = () => {
      // 选区事件在 pointerup / selectionchange 都会来，合并到下一帧。
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        read();
      }, 0);
    };
    document.addEventListener("selectionchange", schedule);
    document.addEventListener("pointerup", schedule);
    return () => {
      document.removeEventListener("selectionchange", schedule);
      document.removeEventListener("pointerup", schedule);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [flowRef, excerpt]);

  const quote = () => {
    const text = selectedText();
    if (text === null) {
      reset();
      return;
    }
    insertFor(sessionId, quoteMarkdown(text));
    reset();
  };

  const startAnnotate = () => {
    const text = selectedText();
    if (text === null) {
      reset();
      return;
    }
    setExcerpt(text);
    setAnnotation("");
    requestAnimationFrame(() => {
      const node = field.current as HTMLTextAreaElement | null;
      node?.focus();
    });
  };

  const add = () => {
    if (excerpt === null) {
      reset();
      return;
    }
    insertFor(sessionId, annotatedMessage(excerpt, annotation));
    reset();
  };

  const close = () => {
    setClosing(true);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(reset, 160);
  };

  if (excerpt !== null) {
    return createPortal(
      h(
        "section",
        {
          className: "dsb-annotation",
          "aria-label": t("Annotate quote"),
          "data-leaving": closing || undefined,
          style: spot
            ? {
                left: Math.min(
                  Math.max(spot.left - 180, 12),
                  Math.max(window.innerWidth - 372, 12),
                ),
                top: Math.min(Math.max(spot.top - 210, 12), window.innerHeight - 220),
              }
            : undefined,
        },
        h(
          "label",
          { className: "dsb-annotation-label", htmlFor: "dsb-annotation-field" },
          t("Annotation"),
        ),
        h("blockquote", { className: "dsb-annotation-quote" }, excerpt),
        h("textarea", {
          id: "dsb-annotation-field",
          ref: field,
          value: annotation,
          rows: 3,
          placeholder: t("Add an annotation…"),
          "aria-label": t("Annotation"),
          onChange: (event) => setAnnotation((event.target as HTMLTextAreaElement).value),
          onKeyDown: (event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
              return;
            }
            if (
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent?.isComposing
            ) {
              event.preventDefault();
              add();
            }
          },
        }),
        h(
          "div",
          { className: "dsb-annotation-actions" },
          h(
            "button",
            {
              type: "button",
              className: "dsb-annotation-cancel",
              onClick: close,
            },
            t("Cancel"),
          ),
          h(
            "button",
            {
              type: "button",
              className: "dsb-annotation-add",
              title: t("Add quote and annotation to the composer · Ctrl+Enter"),
              onClick: add,
            },
            t("Add"),
          ),
        ),
      ),
      document.body,
    );
  }

  if (spot === null) return null;
  return createPortal(
    h(
      "div",
      {
        className: "dsb-selection-actions",
        style: { left: spot.left, top: spot.top },
        // 按下药丸时不要清掉选区：清掉就读不到文本了。
        onPointerDown: (event) => event.preventDefault(),
      },
      h(
        "button",
        {
          type: "button",
          className: "dsb-selection-action",
          "aria-label": t("Quote"),
          onClick: quote,
        },
        t("Quote"),
      ),
      h(
        "button",
        {
          type: "button",
          className: "dsb-selection-action",
          "aria-label": t("Annotate"),
          onClick: startAnnotate,
        },
        t("Annotate"),
      ),
    ),
    document.body,
  );
}
