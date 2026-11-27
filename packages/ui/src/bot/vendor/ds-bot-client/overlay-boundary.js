// [Reactor 本地定制] 移植自上游 DS-Bot v0.3.10 `src/client/overlay-boundary.js`。
// 上游依赖 DSH 的 SlotErrorBoundary：一个浮层渲染报错会把整个 Overlays slot 卸掉，
// 直到刷新窗口，侧栏的 "+" 等入口全部失灵（上游 #2027）。这里把错误隔离在单个浮层内。
//
// 与上游的差异：上游 `actions?.notice?.(...)` 在 Reactor 的 actions 里不存在
// （Reactor 用 `reportError` → `ui.toast`），改调 `reportError`。
import { Component } from 'react'
import { noteClientError } from './diagnostics.js'
import { t } from './i18n.js'

export class OverlayBoundary extends Component {
  state = { failed: false, wasActive: this.props.active !== false, reset: this.props.reset }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  static getDerivedStateFromProps(props, state) {
    const active = props.active !== false
    const reopened = active && !state.wasActive
    const changed = props.reset !== state.reset
    if (active === state.wasActive && !changed) return null
    return {
      wasActive: active,
      reset: props.reset,
      // A lingering overlay drops to active=false after it crashes and dismisses;
      // reset only on an explicit reopen or an active subject/view change.
      ...(state.failed && (reopened || (active && changed)) ? { failed: false } : {}),
    }
  }

  componentDidCatch(error, info) {
    const name = this.props.name || 'overlay'
    console.error(`ds-bot: overlay '${name}' failed`, error, info?.componentStack ?? '')
    noteClientError(`overlay:${name}`, error)
    try {
      this.props.onDismiss?.()
    } catch (failure) {
      console.error(`ds-bot: failed to dismiss overlay '${name}'`, failure)
    }
    if (this.props.notify !== false) {
      try {
        this.props.actions?.reportError?.(error, `overlay:${name}`)
      } catch (failure) {
        console.error(`ds-bot: failed to notify overlay '${name}'`, failure)
      }
    }
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}
