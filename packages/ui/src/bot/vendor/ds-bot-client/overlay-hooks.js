import { useEffect, useRef } from 'react'

// -------------------------------------------------------------------------
// Overlays: new chat, bot exchange, details drawer, context menu

// Escape closes only the newest open layer, so a dialog over the details pane does
// not take the pane down with it.
const escapeLayers = []
const onEscapeKey = (event) => { if (event.key === 'Escape') escapeLayers.at(-1)?.current() }

// [Reactor 本地定制] 从上游 0.4.3 回补的层级常量。
//
// 上游把 `useEscape` 重构成 `(onClose, active, { priority })`，用数字优先级决定
// 「谁是最新一层」（图片灯箱要盖过详情抽屉）。我们的实现是**后进先出**的栈，
// 天然就是「最新打开的最先关」，不需要优先级数字。这里导出常量只为让从上游
// 拷来的模块（`image-lightbox.js`）能编译——调用方传进来的 priority 被忽略。
export const ESCAPE_PRIORITY = {
  PANEL: 10,
  DRAWER: 20,
  DIALOG: 30,
  LIGHTBOX: 40,
}

/**
 * [Reactor 本地定制] 当前是否有浮层占着 Esc。
 *
 * 上游用它给审批快捷键做前置判断：有浮层打开时，`Enter` / `Esc` 属于那个浮层，
 * 不能再被审批卡抢走（否则用户想关对话框，却误批了一个权限请求）。
 *
 * 我们的实现就是「栈非空」——`useEscape` 每注册一层就 push 一次，卸载时 pop。
 */
export function hasEscapeLayer() {
  return escapeLayers.length > 0
}

/**
 * @param {() => void} onClose 关闭回调
 * @param {boolean} [active=true] 上游 0.4.3 的签名里有这一位；false 时不注册
 * @param {{priority?: number}} [_options] 优先级被忽略（见上）
 */
export function useEscape(onClose, active = true, _options) {
  const ref = useRef(onClose)
  ref.current = onClose
  useEffect(() => {
    if (!active) return undefined
    if (escapeLayers.length === 0) window.addEventListener('keydown', onEscapeKey)
    escapeLayers.push(ref)
    return () => {
      const index = escapeLayers.indexOf(ref)
      if (index !== -1) escapeLayers.splice(index, 1)
      if (escapeLayers.length === 0) window.removeEventListener('keydown', onEscapeKey)
    }
  }, [active])
}
