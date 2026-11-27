/**
 * [本地定制] 长粘贴卡片 —— 移植自上游 DS-Bot v0.3.8 `src/client/paste-card.js`（#256）。
 *
 * 上游把长粘贴塞进 composer 自己的附件轨（`input[type=file]` + `DataTransfer`），
 * 卡片和附件一一绑定。Reactor 的 composer 是纯 textarea，没有附件轨，也没有
 * `attachmentIds` 状态；伪造一条附件会在发送时丢内容。这里改成**纯本地折叠**：
 *
 * - 粘贴超长纯文本 → 不进 textarea，而是挂一张卡片（文本完整存在局部 state）；
 * - 发送时把卡片文本按顺序拼在输入框内容前面，内容一字不丢；
 * - 卡片上「放回」把文本插回光标处，「×」丢弃。
 *
 * 状态所有者是 composer 的局部 state（`shell/chat.js`），不写 store、不落盘——
 * 与上游「卡片属于这次草稿」的语义一致，且不引入第二份持久化。
 */
import { createElement as h } from "react";
import { t } from "./i18nText.js";
/**
 * 超过这个长度就折叠。取值与聊天里消息开始折叠的阈值一致，
 * 让「长」在输入框和聊天里是同一个意思。
 */
export const PASTE_LIMIT = 1500;

/** 长到该折叠的粘贴文本，否则 null。 */
export const foldPastedText = (text: unknown): string | null =>
  typeof text === "string" && text.length > PASTE_LIMIT ? text : null;

/** 从 clipboard 事件里取出需要折叠的文本；带文件的粘贴交给浏览器默认行为。 */
export function pastedTextOf(event: ClipboardEvent): string | null {
  if ((event.clipboardData?.files?.length ?? 0) > 0) return null;
  return foldPastedText(event.clipboardData?.getData("text/plain") ?? "");
}

/** 把多条卡片文本按顺序拼到消息前面。 */
export interface PasteBlock {
  id: string;
  text: string;
}

export function withPastes(pastes: readonly { text: string }[], text: string): string {
  const body = text.trim();
  if (pastes.length === 0) return body;
  const head = pastes.map((block) => block.text).join("\n\n");
  return body === "" ? head : `${head}\n\n${body}`;
}

/** 一张粘贴卡片：长度，以及「放回」「丢弃」两个动作。 */
export function PasteCard({
  text,
  onPutBack,
  onRemove,
}: {
  text: string;
  onPutBack: () => void;
  onRemove: () => void;
}) {
  return h(
    "div",
    { className: "dsb-paste-card" },
    h(
      "span",
      { className: "dsb-paste-icon", "aria-hidden": true },
      h(
        "svg",
        {
          width: 16,
          height: 16,
          viewBox: "0 0 20 20",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.5,
          strokeLinecap: "round",
        },
        h("path", { d: "M5 3.5h7l3 3v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1z" }),
        h("path", { d: "M12 3.5V7h3M7 11h6M7 14h4" }),
      ),
    ),
    h(
      "span",
      { className: "dsb-paste-label" },
      t("Pasted text · {count} characters", {
        count: text.length.toLocaleString(),
      }),
    ),
    h(
      "button",
      {
        type: "button",
        className: "dsb-paste-put",
        title: t("Put back into the box"),
        onClick: onPutBack,
      },
      t("Put back"),
    ),
    h(
      "button",
      {
        type: "button",
        className: "dsb-paste-x",
        "aria-label": t("Remove pasted text"),
        title: t("Remove pasted text"),
        onClick: onRemove,
      },
      "×",
    ),
  );
}

/** 本会话仍在输入框上方的粘贴卡片。 */
export function PasteDock({
  blocks,
  onPutBack,
  onRemove,
}: {
  blocks: readonly PasteBlock[];
  onPutBack: (block: PasteBlock) => void;
  onRemove: (block: PasteBlock) => void;
}) {
  if (blocks.length === 0) return null;
  return h(
    "div",
    { className: "dsb-paste-dock" },
    blocks.map((block) =>
      h(PasteCard, {
        key: block.id,
        text: block.text,
        onPutBack: () => onPutBack(block),
        onRemove: () => onRemove(block),
      }),
    ),
  );
}
