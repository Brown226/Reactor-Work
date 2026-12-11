/**
 * Server-V2 回环登录的浏览器回调页。
 *
 * 纯静态 HTML 模板：无 IO、无状态，只做成功/失败两种结果的展示。
 * 从 serverV2Auth.ts 拆出，避免认证模块被模板顶过单文件行数上限。
 */

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

export function callbackHtml(ok: boolean, message: string): string {
  const title = escapeHtml(ok ? "登录成功" : "登录失败");
  const safeMessage = escapeHtml(message);
  const state = ok ? "success" : "error";
  const eyebrow = ok ? "AUTHORIZATION COMPLETE" : "AUTHORIZATION FAILED";
  const icon = ok
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8v4"/><path d="M12 16h.01"/><circle cx="12" cy="12" r="9"/></svg>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="robots" content="noindex">
  <title>${title}</title>
  <style>
    :root {
      color-scheme: light;
      --color-background: #f5f6f8;
      --color-background-alt: #eceff3;
      --color-card: #ffffff;
      --color-foreground: #171717;
      --color-foreground-subtle: #525252;
      --color-foreground-subtlest: #737373;
      --color-border: rgba(13, 13, 13, 0.1);
      --color-card-border: rgba(13, 13, 13, 0.12);
      --color-primary: #0061af;
      --color-primary-foreground: #ffffff;
      --color-success: #1e8a3e;
      --color-success-surface: #e9f6ec;
      --color-success-ring: rgba(30, 138, 62, 0.14);
      --color-success-glow: rgba(30, 138, 62, 0.16);
      --color-destructive: #b42318;
      --color-destructive-surface: #fdecea;
      --color-destructive-ring: rgba(180, 35, 24, 0.14);
      --color-destructive-glow: rgba(180, 35, 24, 0.16);
      --color-grid: rgba(13, 13, 13, 0.035);
      --shadow-card: 0 1px 2px rgba(13, 13, 13, 0.04), 0 18px 50px rgba(13, 13, 13, 0.08);
      --text-ui-xl: 18px;
      --text-ui-base: 14px;
      --text-ui-sm: 12px;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        color-scheme: dark;
        --color-background: #101113;
        --color-background-alt: #17191c;
        --color-card: #2b2b2b;
        --color-foreground: #f5f5f5;
        --color-foreground-subtle: #c4c4c4;
        --color-foreground-subtlest: #a3a3a3;
        --color-border: rgba(255, 255, 255, 0.1);
        --color-card-border: rgba(255, 255, 255, 0.12);
        --color-primary: #2fe0f9;
        --color-primary-foreground: #082b45;
        --color-success: #46bf72;
        --color-success-surface: #193b2a;
        --color-success-ring: rgba(70, 191, 114, 0.2);
        --color-success-glow: rgba(70, 191, 114, 0.18);
        --color-destructive: #ff6b6b;
        --color-destructive-surface: #452222;
        --color-destructive-ring: rgba(255, 107, 107, 0.2);
        --color-destructive-glow: rgba(255, 107, 107, 0.18);
        --color-grid: rgba(255, 255, 255, 0.035);
        --shadow-card: 0 1px 2px rgba(0, 0, 0, 0.3), 0 24px 64px rgba(0, 0, 0, 0.34);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-width: 280px;
      min-height: 100vh;
      min-height: 100svh;
      display: grid;
      place-items: center;
      padding: 64px 24px;
      background:
        radial-gradient(circle at 50% 30%, var(--color-background-alt), transparent 58%),
        var(--color-background);
      color: var(--color-foreground);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: var(--text-ui-base);
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
    }
    body::before {
      content: "";
      position: fixed;
      inset: 0;
      z-index: -1;
      pointer-events: none;
      background-image:
        linear-gradient(var(--color-grid) 1px, transparent 1px),
        linear-gradient(90deg, var(--color-grid) 1px, transparent 1px);
      background-size: 40px 40px;
      mask-image: radial-gradient(circle at 50% 42%, black, transparent 72%);
    }
    main { width: 100%; display: grid; justify-items: center; gap: 20px; }
    .card {
      position: relative;
      width: min(100%, 460px);
      padding: 40px;
      overflow: hidden;
      border: 1px solid var(--color-card-border);
      border-radius: 20px;
      background: var(--color-card);
      box-shadow: var(--shadow-card);
      animation: card-in 480ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .card::before {
      content: "";
      position: absolute;
      inset: 0 0 auto;
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--color-status-ring), transparent);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 36px;
      font-size: var(--text-ui-base);
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .brand-mark {
      width: 28px;
      height: 28px;
      display: grid;
      place-items: center;
      border-radius: 8px;
      background: var(--color-primary);
      color: var(--color-primary-foreground);
      font-size: var(--text-ui-sm);
      font-weight: 700;
    }
    .status-visual {
      position: relative;
      display: grid;
      place-items: center;
      width: 88px;
      height: 88px;
      margin-bottom: 28px;
    }
    .status-visual::before,
    .status-visual::after {
      content: "";
      position: absolute;
      inset: 0;
      border: 1px solid var(--color-status-ring);
      border-radius: 999px;
    }
    .status-visual::after {
      inset: 10px;
      background: var(--color-status-glow);
      animation: status-pulse 2.4s ease-out infinite;
    }
    .status-icon {
      position: relative;
      z-index: 1;
      width: 56px;
      height: 56px;
      display: grid;
      place-items: center;
      border-radius: 999px;
      background: var(--color-status-surface);
      color: var(--color-status);
      box-shadow: 0 0 0 8px var(--color-card);
    }
    .status-icon svg { width: 28px; height: 28px; }
    .eyebrow {
      margin: 0 0 10px;
      color: var(--color-status);
      font-size: var(--text-ui-sm);
      font-weight: 600;
      letter-spacing: 0.12em;
    }
    h1 {
      margin: 0 0 8px;
      font-size: calc(var(--text-ui-xl) + 10px);
      font-weight: 600;
      line-height: 1.3;
      letter-spacing: -0.03em;
    }
    .message {
      margin: 0;
      color: var(--color-foreground-subtle);
      font-size: var(--text-ui-base);
      line-height: 1.75;
      overflow-wrap: anywhere;
    }
    .next-step {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      margin-top: 24px;
      padding: 14px 16px;
      border: 1px solid var(--color-border);
      border-radius: 12px;
      background: var(--color-background-alt);
    }
    .step-icon {
      flex: 0 0 auto;
      width: 20px;
      height: 20px;
      margin-top: 2px;
      color: var(--color-status);
    }
    .step-icon svg { width: 100%; height: 100%; }
    .step-copy { min-width: 0; }
    .step-copy strong {
      display: block;
      color: var(--color-foreground);
      font-size: var(--text-ui-base);
      font-weight: 600;
    }
    .step-copy span {
      display: block;
      margin-top: 2px;
      color: var(--color-foreground-subtle);
      font-size: var(--text-ui-sm);
      line-height: 1.6;
    }
    .actions {
      display: flex;
      align-items: center;
      margin-top: 28px;
      padding-top: 24px;
      border-top: 1px solid var(--color-border);
    }
    .return-button {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      width: 100%;
      min-height: 40px;
      padding: 9px 16px;
      border: 1px solid transparent;
      border-radius: 10px;
      background: var(--color-primary);
      color: var(--color-primary-foreground);
      font: inherit;
      font-size: var(--text-ui-base);
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      transition: filter 160ms ease, transform 160ms ease;
    }
    .return-button:hover { filter: brightness(1.06); }
    .return-button:active { transform: translateY(1px); }
    .return-button:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 3px;
    }
    .return-button svg { width: 16px; height: 16px; }
    .card[data-state="success"] {
      --color-status: var(--color-success);
      --color-status-surface: var(--color-success-surface);
      --color-status-ring: var(--color-success-ring);
      --color-status-glow: var(--color-success-glow);
    }
    .card[data-state="error"] {
      --color-status: var(--color-destructive);
      --color-status-surface: var(--color-destructive-surface);
      --color-status-ring: var(--color-destructive-ring);
      --color-status-glow: var(--color-destructive-glow);
    }
    @keyframes card-in {
      from { opacity: 0; transform: translateY(12px) scale(0.985); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    @keyframes status-pulse {
      0% { opacity: 0.8; transform: scale(0.82); }
      70%, 100% { opacity: 0; transform: scale(1.18); }
    }
    @media (max-width: 480px) {
      body { padding: 24px 16px; }
      .card { padding: 28px 24px; border-radius: 16px; }
      .brand { margin-bottom: 28px; }
      .status-visual { width: 76px; height: 76px; margin-bottom: 24px; }
      .status-icon { width: 50px; height: 50px; }
      h1 { font-size: calc(var(--text-ui-xl) + 6px); }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation: none !important;
        transition: none !important;
      }
    }
  </style>
</head>
<body>
  <main>
    <section class="card" data-state="${state}" aria-labelledby="status-title">
      <div class="brand" aria-label="睿核智伴">
        <span class="brand-mark" aria-hidden="true">R</span>
        <span>睿核智伴</span>
      </div>
      <div class="status-visual" aria-hidden="true">
        <div class="status-icon">${icon}</div>
      </div>
      <p class="eyebrow">${eyebrow}</p>
      <h1 id="status-title">${title}</h1>
      <p class="message" role="${ok ? "status" : "alert"}">${safeMessage}</p>
      <div class="next-step">
        <span class="step-icon" aria-hidden="true">${icon}</span>
        <div class="step-copy">
          <strong>${ok ? "接下来" : "重新尝试"}</strong>
          <span>${ok ? "桌面端会自动继续，无需重复授权。" : "检查服务端地址与账号后，再发起一次登录。"}</span>
        </div>
      </div>
      <div class="actions">
        <button class="return-button" type="button" id="return-to-reactor">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>
          返回睿核智伴
        </button>
      </div>
    </section>
  </main>
  <script>
    document.getElementById("return-to-reactor").addEventListener("click", function () {
      window.close();
      window.setTimeout(function () { window.location.replace("about:blank"); }, 120);
    });
  </script>
</body>
</html>`;
}
