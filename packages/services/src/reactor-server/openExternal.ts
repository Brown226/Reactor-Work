import { spawn } from "node:child_process";

/**
 * 在系统默认浏览器中打开 OAuth 授权页。
 *
 * 只允许 http/https；参数通过 spawn 数组传递，不经过 shell，避免 URL 中的
 * `&`、引号等字符被解释成命令。桌面 Host 可注入自己的实现（例如 Electron
 * Main 的 shell.openExternal），这里提供无 Electron 依赖的本地兜底。
 */
export async function openExternalUrl(rawUrl: string): Promise<void> {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`拒绝打开非 HTTP(S) 地址: ${url.protocol}`);
  }

  const command =
    process.platform === "win32"
      ? { file: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url.toString()] }
      : process.platform === "darwin"
        ? { file: "open", args: [url.toString()] }
        : { file: "xdg-open", args: [url.toString()] };

  await new Promise<void>((resolve, reject) => {
    const child = spawn(command.file, command.args, {
      stdio: "ignore",
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
