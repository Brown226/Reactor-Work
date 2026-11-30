// [Reactor 本地定制] 审批卡的键盘语义 —— 移植自上游 DS-Bot 0.4.3
// `app/ui/src/approval-dock.js` 的 `matchApprovalShortcut` 与
// `foregroundApprovalsOf`。
//
// 为什么只取这两个函数、不整份拷 `approval-dock.js`：那份文件的主体是
// `ApprovalCard` / `ApprovalDock` 组件（依赖 17 条 `dsb-approval-*` CSS 与
// `roster.readOnly` / `alwaysAllow` 字段），Reactor 的审批 UI 在
// `shell/chat.js` 里另有实现。这两个函数是**纯判断**，可以直接复用：
//   - `matchApprovalShortcut`：Enter = 允许一次、Esc = 拒绝，但只在「焦点在卡内、
//     没有浮层、不在输入框、非 IME 组词、无修饰键」时才生效。这套条件写得很细
//     （上游踩过误批权限的坑），自己重写必然漏。
//   - `foregroundApprovalsOf`：只取「前台 DM / Classic」的审批，排除群聊与后台
//     任务的（那些由 HeaderPill 的 ApprovalIslandPod / TaskIslandPod 负责）。
import { isImeComposing } from './enter-key.js'
import { hasEscapeLayer } from './overlay-hooks.js'

const EMPTY_APPROVALS = []

function isEditableElement(node) {
  if (!node || typeof node !== 'object') return false
  if (node.isContentEditable === true) return true
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (typeof node.closest === 'function') {
    return Boolean(node.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'))
  }
  return false
}

function isInteractiveElement(node) {
  if (!node || typeof node !== 'object') return false
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : ''
  if (tag === 'BUTTON' || tag === 'SUMMARY') return true
  if (tag === 'A' && typeof node.getAttribute === 'function' && node.getAttribute('href') !== null) return true
  if (typeof node.closest === 'function') {
    return Boolean(node.closest('button, a[href], summary, [role="button"], [role="menuitem"], [role="option"]'))
  }
  return false
}

function hasOpenModalInDom(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return false
  return Boolean(doc.querySelector('[aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'))
}

/**
 * 匹配审批卡上的键盘快捷键：`Enter` = 允许一次，`Escape` = 拒绝。
 *
 * 只在下列条件**全部**成立时才响应（任何一条不满足都返回 null）：
 * - 事件未被处理过、不是长按重复；
 * - 不在 IME 组词中（含 CJK 收尾的 keyCode 229）；
 * - 没有修饰键（Shift / Cmd / Ctrl / Alt）；
 * - 没有浮层占着 Esc（`hasEscapeLayer()`）也没有打开的 modal / menu / listbox；
 * - 焦点在审批卡**内部**（`cardEl` 或 `event.currentTarget`）；
 * - 焦点与事件目标都不是可编辑元素；
 * - `Enter` 时焦点不在卡内的按钮 / 链接上（那是用户想点那个按钮）。
 *
 * @param {KeyboardEvent} event
 * @param {object} [options]
 * @returns {'allow' | 'reject' | null}
 */
export function matchApprovalShortcut(event, {
  cardEl = null,
  doc = typeof document !== 'undefined' ? document : null,
  escapeLayerOpen = hasEscapeLayer(),
  composing = false,
  compositionEnded = false,
} = {}) {
  if (!event || event.defaultPrevented || event.repeat) return null
  if (composing || compositionEnded || isImeComposing(event)) return null
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return null
  if (escapeLayerOpen || hasOpenModalInDom(doc)) return null
  const container = cardEl ?? event.currentTarget ?? null
  const active = doc?.activeElement ?? null
  if (!container || typeof container.contains !== 'function' || !active || !container.contains(active)) return null
  if (isEditableElement(event.target) || isEditableElement(active)) return null

  if (event.key === 'Escape') return 'reject'
  if (event.key === 'Enter') {
    if (isInteractiveElement(event.target) || isInteractiveElement(active)) return null
    return 'allow'
  }
  return null
}

/**
 * 只挑「前台 DM / Classic」的审批（排除群聊与后台任务的，那些由 HeaderPill 的
 * ApprovalIslandPod / TaskIslandPod 负责）。
 */
export function foregroundApprovalsOf(approvals, botId, sessionId = null) {
  if (!Array.isArray(approvals) || approvals.length === 0) return EMPTY_APPROVALS
  if (botId) {
    return approvals.filter(entry => entry
      && entry.botId === botId
      && !entry.taskId
      && !entry.roomId
      && entry.answerable !== false)
  }
  if (sessionId) {
    return approvals.filter(entry => entry
      && (entry.sessionId === sessionId || entry.ownerSessionId === sessionId)
      && !entry.botId
      && !entry.taskId
      && !entry.roomId
      && entry.answerable !== false)
  }
  return EMPTY_APPROVALS
}
