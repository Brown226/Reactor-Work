import * as React from "react";

/**
 * Radix 模态浮层的关闭动画可见性兜底。
 *
 * 修复原因：Radix 的 Presence 只在收到 `animationend` / `animationcancel` 时才卸载节点。
 * 窗口处于后台（`document.hidden === true`，如最小化、被其它窗口完全遮挡、锁屏）时，
 * Chromium 会暂停 CSS 动画且不派发这两个事件，退出动画停在 `data-state="closed"` 不结束。
 * 结果是遮罩永久留在 DOM 里，`body` 一直被 Radix 锁在 `pointer-events: none`，
 * 回到前台后整个界面都点不动（模型设置页「编辑」按钮点击无反应即此现象）。
 *
 * 处理：节点进入 closed 时或文档重新可见时，若仍停在 closed 且没有运行中的动画，
 * 补发一次 animationend 让 Presence 收尾。有动画在跑时不动，避免截断正常退出动画。
 */
export function useRadixCloseAnimationFallback(nodeRef: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    const node = nodeRef.current;
    if (!node) return;

    const settleIfStuckClosed = () => {
      if (document.visibilityState === "hidden") return;
      if (node.getAttribute("data-state") !== "closed") return;
      // 还有动画在跑说明退出过程正常，交给 Presence 自己的 animationend。
      if (node.getAnimations().length > 0) return;
      node.dispatchEvent(new AnimationEvent("animationend", { bubbles: true }));
    };

    // 节点进入 closed 的那一刻可能正在后台，这里同时监听属性变化与可见性恢复。
    const observer = new MutationObserver(settleIfStuckClosed);
    observer.observe(node, { attributes: true, attributeFilter: ["data-state"] });
    settleIfStuckClosed();
    document.addEventListener("visibilitychange", settleIfStuckClosed);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", settleIfStuckClosed);
    };
  }, [nodeRef]);
}
