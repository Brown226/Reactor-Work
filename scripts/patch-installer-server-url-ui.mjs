#!/usr/bin/env node
/**
 * Reactor 安装包「服务器地址预置」后处理工具 —— 本地可视化界面（本地网页，无外网依赖）。
 *
 * 用法：
 *   node scripts/patch-installer-server-url-ui.mjs
 *   node scripts/patch-installer-server-url-ui.mjs --in <安装包.exe> --url <http(s)://host:port>
 *   node scripts/patch-installer-server-url-ui.mjs --no-open --port 38917
 *
 * 做的事：在本机 127.0.0.1 起一个只监听回环地址的小 HTTP 服务，打开默认浏览器：
 *   选安装包 → 填服务器地址 → 点「生成」→ 调用同目录的 patch-installer-server-url.mjs 出包
 *   全程在本机完成，不上传任何文件，不联网。
 *
 * 选项：
 *   --in <path>      预填的原始安装包路径（也可以直接把 exe 拖到 .cmd 上）
 *   --url <url>      预填的服务器地址
 *   --port <n>       监听端口，默认 0（系统随机分配空闲端口）
 *   --no-open        不自动打开浏览器（调试 / 脚本化用）
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(SCRIPT_DIR, "patch-installer-server-url.mjs");
const HTML_PATH = join(SCRIPT_DIR, "patch-installer-server-url-ui.html");
const DEFAULT_APP_DIR = "睿核智伴";
const MAX_BODY_BYTES = 1024 * 1024;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--no-open") {
      args.noOpen = true;
      continue;
    }
    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      if (!args.input) args.input = token;
      continue;
    }
    const key = token.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    const value = argv[i + 1];
    if (value == null || value.startsWith("--")) throw new Error(`参数 ${token} 缺少取值`);
    args[key] = value;
    i += 1;
  }
  return args;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejectBody(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolveBody({});
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        rejectBody(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", rejectBody);
  });
}

/** 用 Windows 自带的 PowerShell 弹一个原生「打开文件」对话框，拿到用户选的绝对路径。 */
function pickInstallerFile() {
  return new Promise((resolvePick, rejectPick) => {
    const tmpTxt = join(tmpdir(), `reactor-pick-${randomBytes(4).toString("hex")}.txt`);
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms | Out-Null",
      "$d = New-Object System.Windows.Forms.OpenFileDialog",
      "$d.Title = '选择 Reactor 安装包'",
      "$d.Filter = 'Windows 安装包 (*.exe)|*.exe|所有文件 (*.*)|*.*'",
      "$d.Multiselect = $false",
      "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {",
      "  [System.IO.File]::WriteAllText($env:REACTOR_PICK_OUT, $d.FileName, [System.Text.Encoding]::UTF8)",
      "}",
    ].join("\r\n");
    const encoded = Buffer.from(psScript, "utf16le").toString("base64");
    const powershell =
      join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(powershell, ["-NoProfile", "-STA", "-EncodedCommand", encoded], {
      env: { ...process.env, REACTOR_PICK_OUT: tmpTxt },
      windowsHide: true,
      stdio: "ignore",
    });
    child.on("error", (error) => {
      rmSync(tmpTxt, { force: true });
      rejectPick(error);
    });
    child.on("close", () => {
      let picked = "";
      try {
        if (existsSync(tmpTxt)) picked = readFileSync(tmpTxt, "utf8").replace(/^\uFEFF/, "").trim();
      } catch {
        /* 忽略读取失败 */
      }
      rmSync(tmpTxt, { force: true });
      resolvePick(picked);
    });
  });
}

function runCli(args) {
  return new Promise((resolveRun) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: resolve(SCRIPT_DIR, ".."),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const cap = (text, chunk) => (text + chunk.toString("utf8")).slice(-60000);
    child.stdout.on("data", (chunk) => {
      stdout = cap(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = cap(stderr, chunk);
    });
    child.on("error", (error) => {
      resolveRun({ ok: false, code: -1, stdout, stderr: String(error), elapsedMs: Date.now() - startedAt });
    });
    child.on("close", (code) => {
      resolveRun({ ok: code === 0, code, stdout: stdout.trim(), stderr: stderr.trim(), elapsedMs: Date.now() - startedAt });
    });
  });
}

function openBrowser(url) {
  if (process.platform === "win32") {
    spawn("cmd.exe", ["/c", "start", "", url], { stdio: "ignore", windowsHide: true, detached: true }).unref();
  } else {
    spawn("xdg-open", [url], { stdio: "ignore", detached: true }).unref();
  }
}

function revealInExplorer(filePath) {
  if (process.platform !== "win32") return;
  spawn("explorer.exe", ["/select,", filePath], { stdio: "ignore" }).unref();
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  // 打包后的单 exe 自测时可以设这个环境变量，避免自动弹浏览器
  if (process.env.REACTOR_PATCH_NO_OPEN === "1") opts.noOpen = true;
  if (opts.help) {
    console.log("用法: node scripts/patch-installer-server-url-ui.mjs [--in <安装包.exe>] [--url <地址>] [--port <n>] [--no-open]");
    return;
  }
  if (!existsSync(HTML_PATH)) throw new Error(`缺少界面文件: ${HTML_PATH}`);
  if (!existsSync(CLI_PATH)) throw new Error(`缺少核心脚本: ${CLI_PATH}`);

  const initial = {
    input: opts.input ? resolve(opts.input) : "",
    url: opts.url ?? "",
    appDir: DEFAULT_APP_DIR,
  };
  let running = false;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const html = readFileSync(HTML_PATH, "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(html);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, { ok: true, pid: process.pid });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/defaults") {
        sendJson(res, 200, initial);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/pick") {
        const picked = await pickInstallerFile();
        sendJson(res, 200, { path: picked });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/run") {
        if (running) {
          sendJson(res, 409, { ok: false, stderr: "上一次生成还没结束，请稍等几秒" });
          return;
        }
        const body = await readJsonBody(req);
        const inputRaw = String(body.input ?? "").trim().replace(/^"|"$/g, "");
        const serverUrl = String(body.url ?? "").trim();
        const outRaw = String(body.out ?? "").trim().replace(/^"|"$/g, "");
        const appDir = String(body.appDir ?? "").trim() || DEFAULT_APP_DIR;
        if (!inputRaw) throw new Error("请先选择原始安装包");
        if (!serverUrl) throw new Error("请填写服务器地址");

        const inPath = resolve(inputRaw);
        const outPath = outRaw ? resolve(outRaw) : join(dirname(inPath), `${basename(inPath).replace(/\.exe$/i, "")}-patched.exe`);
        const cliArgs = ["--in", inPath, "--url", serverUrl, "--out", outPath];
        if (appDir !== DEFAULT_APP_DIR) cliArgs.push("--app-dir", appDir);

        running = true;
        let run;
        try {
          run = await runCli(cliArgs);
        } finally {
          running = false;
        }
        sendJson(res, 200, { ...run, outFile: run.ok ? outPath : "" });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/reveal") {
        const body = await readJsonBody(req);
        const filePath = String(body.path ?? "").trim();
        if (filePath && existsSync(filePath)) revealInExplorer(filePath);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/shutdown") {
        sendJson(res, 200, { ok: true });
        setTimeout(() => process.exit(0), 120);
        return;
      }
      sendJson(res, 404, { ok: false, error: "not found" });
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  server.on("error", (error) => {
    console.error(`[error] 本地服务启动失败: ${error.message}`);
    process.exitCode = 1;
  });

  server.listen(Number(opts.port ?? 0), "127.0.0.1", () => {
    const address = server.address();
    const pageUrl = `http://127.0.0.1:${address.port}/`;
    console.log("");
    console.log("  可视化界面已启动： " + pageUrl);
    console.log("  保持本窗口开着，用完直接关掉即可。");
    console.log("");
    if (!opts.noOpen) openBrowser(pageUrl);
  });
}

try {
  main();
} catch (error) {
  console.error(`[error] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}