/**
 * `showConfirm` 模块级桥。
 *
 * ## 为什么需要它
 *
 * EvoFlow 的知识库 UI 用模块级 `showConfirm(text) => Promise<boolean>`
 * （它的 `components/modal.js`）。而我们的确认对话框是 React hook
 * `useConfirmDialog()`（底层 `useConfirmDialogStore`），只能在组件里调。
 *
 * UI 代码有 12 处 `await showConfirm(...)`，改它们是纯机械劳动且会diff 很吵；
 * 这里提供一个同形状的模块级函数，内部直接驱动 store —— 复用同一套
 * ConfirmDialog 组件与 E2E testId，不新建第二套弹窗。
 *
 * 注意：本文件是 UI 代码的适配层，不是新的弹窗实现。
 */
import { useConfirmDialogStore } from "../store/confirmDialogStore.js";

/**
 * 弹一个确认框，返回用户是否确认。
 *
 * @param message 说明文字。EvoFlow 的 showConfirm 只收一段文本，
 *         我们把它放到 description，标题用固定「确认」——知识库的确认
 *         场景（停用/删除/移动）都是同一个语义，不值得为每个调用点起标题。
 */
export function showConfirm(message: string): Promise<boolean> {
  return useConfirmDialogStore.getState().requestConfirmation({
    title: "确认",
    description: String(message ?? ""),
    confirmLabel: "确认",
    cancelLabel: "取消",
    intent: "knowledge-confirm",
  });
}

/** 与 EvoFlow `showModal` 同形状的提示框（只有确认，没有取消）。 */
export function showModal(message: string): Promise<boolean> {
  return useConfirmDialogStore.getState().requestConfirmation({
    title: "提示",
    description: String(message ?? ""),
    confirmLabel: "知道了",
    requiredAcknowledgement: true,
    intent: "knowledge-modal",
  });
}

/**
 * 与 EvoFlow `showPrompt` 同形状的输入框。
 *
 * [为什么不用 window.prompt] Electron 的渲染进程不支持 `window.prompt`
 * （调用会直接抛 "prompt() is and will not be supported"）。EvoFlow 页面里
 * 新建/重命名文件夹、移动文档三处都用了它，在桌面端会静默失败。
 *
 * 这里用知识库页面自己的弹窗样式（`.ko-modal`）搭一个一次性的输入框，
 * 挂到 `.knowledge-owned-page` 内部以便继承 `--kb-*` 主题变量。
 */
export function showPrompt(message: string, defaultValue = ""): Promise<string | null> {
  return new Promise((resolve) => {
    const host = document.querySelector(".knowledge-owned-page") ?? document.body;

    const backdrop = document.createElement("div");
    backdrop.className = "ko-modal-backdrop";
    const modal = document.createElement("div");
    modal.className = "ko-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");

    const title = document.createElement("h2");
    title.textContent = message;
    title.style.whiteSpace = "pre-line";

    const field = document.createElement("label");
    field.className = "ko-modal__field";
    const input = document.createElement("input");
    input.type = "text";
    input.value = defaultValue;
    input.autofocus = true;
    field.append(input);

    const actions = document.createElement("div");
    actions.className = "ko-modal__actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ko-btn";
    cancel.textContent = "取消";
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "ko-btn primary";
    confirm.textContent = "确定";
    actions.append(cancel, confirm);

    modal.append(title, field, actions);
    backdrop.append(modal);
    host.append(backdrop);
    input.focus();
    input.select();

    const finish = (value: string | null) => {
      backdrop.remove();
      document.removeEventListener("keydown", onKey);
      resolve(value);
    };
    const submit = () => {
      const value = input.value.trim();
      finish(value || null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
      } else if (event.key === "Enter") {
        event.preventDefault();
        submit();
      }
    };
    document.addEventListener("keydown", onKey);
    cancel.addEventListener("click", () => finish(null));
    confirm.addEventListener("click", submit);
    backdrop.addEventListener("mousedown", (event) => {
      if (event.target === backdrop) finish(null);
    });
  });
}
