import { useEffect } from "react";

/**
 * 把文档可见性同步到 `<html data-reactor-doc-hidden>`。
 *
 * 修复原因：Electron 窗口失去焦点或被其它窗口完全遮挡时，Chromium 把页面判定为
 * `document.hidden`，compositor 停摆，CSS 动画不推进也不派发 `animationend`。
 * 此时打开 Radix 弹窗，enter 动画会停在 currentTime=0、opacity=0，弹窗不可见但遮罩
 * 已生效并锁住 body，整个界面点不动（模型设置页「编辑」按钮卡死即此现象）。
 *
 * styles.css 里用该属性让浮层在文档不可见期间直接落到最终态，不依赖被暂停的动画推进。
 * 窗口重新可见后属性被移除，动画恢复正常。
 */
export function useDocumentHiddenAttribute() {
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      if (document.visibilityState === "hidden") {
        root.setAttribute("data-reactor-doc-hidden", "");
      } else {
        root.removeAttribute("data-reactor-doc-hidden");
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      root.removeAttribute("data-reactor-doc-hidden");
    };
  }, []);
}
