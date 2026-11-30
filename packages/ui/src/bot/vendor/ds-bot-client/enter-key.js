// Enter submits only while the preference sends on Enter; off, a plain Enter is the
// field's own newline and only the send button submits. Before the roster answers,
// the snapshot's prefs come from the window's cache, so a saved `false` already holds.
export const sendsOnEnter = prefs => prefs?.enterToSend !== false

// [Reactor 本地定制] 从上游 0.4.3 回补。
//
// Safari/Chromium 在 CJK 输入法组词的收尾 Enter 上会发 `keyCode === 229`，
// 而此时 `isComposing` 已经是 false。只看 `isComposing` 会把「选词的回车」
// 当成「发送」，中文/日文用户打一半就被发出去。审批快捷键匹配也用它。
export const isImeComposing = event => Boolean(
  event?.isComposing || event?.nativeEvent?.isComposing || event?.keyCode === 229 || event?.nativeEvent?.keyCode === 229,
)

// Plain Enter can insert a line instead of submitting. Menus, modified shortcuts,
// and IME confirmation keep the host composer's own behavior.
export function insertComposerNewline(event, inputActions) {
  if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
    || isImeComposing(event) || event.getModifierState?.('AltGraph')) return false
  const target = event.target
  if (typeof target?.closest !== 'function' || !target.closest('[data-composer-card] [role="textbox"]')) return false
  if (target.closest('[data-composer-composing]')) return false
  if (target.ownerDocument?.querySelector('[role="listbox"]')) return false
  if (typeof inputActions?.captureInsertion !== 'function' || typeof inputActions?.insertText !== 'function') return false
  event.preventDefault()
  event.stopImmediatePropagation()
  inputActions.insertText('\n', inputActions.captureInsertion())
  return true
}
