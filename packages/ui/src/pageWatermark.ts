/**
 * 全局页面水印：客户端（Desktop 渲染进程）与 Web 端共用同一层 DOM 覆盖。
 *
 * 用独立 fixed 覆盖层而不是背景图，保证弹窗、抽屉、滚动内容上方都能看到；
 * pointer-events:none 不拦截任何点击与选择。水印内容可按需修改 WATERMARK_TEXT。
 */
const WATERMARK_TEXT = "数字化管理科 ：AI生成内容，仅供参考";
const WATERMARK_ELEMENT_ID = "zcode-page-watermark";

function buildWatermarkBackgroundImage(): string {
  const escapedText = WATERMARK_TEXT.replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  // 平铺瓦片：斜向 -24°，中间灰 + 低透明度，在浅色/深色主题下都可见但不抢内容。
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="440" height="260" viewBox="0 0 440 260">` +
    `<text x="220" y="130" fill="rgba(128,128,128,0.22)" ` +
    `font-family="'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',sans-serif" ` +
    `font-size="15" text-anchor="middle" dominant-baseline="middle" ` +
    `transform="rotate(-24 220 130)">${escapedText}</text>` +
    `</svg>`;
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}

function mountWatermark(): void {
  if (document.getElementById(WATERMARK_ELEMENT_ID)) return;
  const element = document.createElement("div");
  element.id = WATERMARK_ELEMENT_ID;
  element.setAttribute("aria-hidden", "true");
  Object.assign(element.style, {
    position: "fixed",
    inset: "0",
    pointerEvents: "none",
    userSelect: "none",
    zIndex: "2147483000",
    backgroundImage: buildWatermarkBackgroundImage(),
    backgroundRepeat: "repeat",
    backgroundPosition: "0 0",
  });
  document.body.appendChild(element);
}

/** 幂等安装全局页面水印；非浏览器环境或 DOM 尚未就绪时安全跳过/延后。 */
export function installPageWatermark(): void {
  if (typeof document === "undefined") return;
  if (!document.body) {
    document.addEventListener("DOMContentLoaded", mountWatermark, { once: true });
    return;
  }
  mountWatermark();
}
