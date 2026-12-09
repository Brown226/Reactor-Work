// 把导出的插件包 + 中文元数据 + 图标上传到企业服务端插件市场。
// 用法: node scripts/upload-plugins-to-server.mjs --dir <导出目录> --base <服务端地址> [--only a,b] [--dry-run]
//
// 为什么不用 curl：Git Bash 下 curl -F 传中文会被本地代码页转坏，服务端报
// 「display_name 含损坏字符」。Node 的 FormData 按 UTF-8 编码，不受终端代码页影响。
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
const dir = arg("dir");
const base = arg("base");
if (!dir || !base) {
  console.error("用法: node scripts/upload-plugins-to-server.mjs --dir <导出目录> --base <服务端地址>");
  process.exit(1);
}
const only = arg("only") ? new Set(arg("only").split(",").map((s) => s.trim())) : null;
const dryRun = args.includes("--dry-run");
const cookie = process.env.REACTOR_ADMIN_COOKIE ?? "";
if (!dryRun && !cookie) {
  console.error("缺少 REACTOR_ADMIN_COOKIE（浏览器登录后的 monkeyai_session 值）");
  process.exit(1);
}

const outDir = resolve(dir);
const manifest = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf8"));
const iconDir = join(outDir, "icons");
const ICON_EXT = ["png", "svg", "jpg", "webp"];

function findIcon(name) {
  for (const ext of ICON_EXT) {
    const p = join(iconDir, `${name}.${ext}`);
    if (existsSync(p)) return p;
  }
  return null;
}

let ok = 0;
const failures = [];
for (const entry of manifest.plugins) {
  if (only && !only.has(entry.name)) continue;
  const zipPath = join(outDir, entry.file);
  if (!existsSync(zipPath)) {
    failures.push({ name: entry.name, reason: `缺少 ${entry.file}` });
    continue;
  }
  const iconPath = findIcon(entry.name);
  if (dryRun) {
    console.log(
      `DRY  ${entry.name.padEnd(26)} ${entry.file}  zh=${entry.displayNameZh}  icon=${iconPath ? basename(iconPath) : "(无)"}`,
    );
    continue;
  }
  const form = new FormData();
  form.set("package", new Blob([readFileSync(zipPath)], { type: "application/zip" }), entry.file);
  form.set("display_name", entry.displayNameZh);
  if (entry.category) form.set("category", entry.category);
  if (entry.author) form.set("author", entry.author);
  if (entry.descriptionZh) form.set("description", entry.descriptionZh);
  if (iconPath) {
    const type = iconPath.endsWith(".svg") ? "image/svg+xml" : "image/png";
    form.set("icon", new Blob([readFileSync(iconPath)], { type }), basename(iconPath));
  }
  const res = await fetch(`${base.replace(/\/$/, "")}/api/admin/v1/plugins`, {
    method: "POST",
    headers: { cookie },
    body: form,
  });
  const text = await res.text();
  if (res.ok) {
    ok += 1;
    console.log(`OK   ${entry.name.padEnd(26)} ${entry.version}  ${entry.displayNameZh}`);
  } else {
    failures.push({ name: entry.name, reason: `HTTP ${res.status} ${text.slice(0, 200)}` });
    console.log(`FAIL ${entry.name.padEnd(26)} HTTP ${res.status} ${text.slice(0, 160)}`);
  }
}

console.log(`\n上传完成: ${ok} 个`);
if (failures.length) {
  console.log(`失败 ${failures.length} 个:`);
  for (const f of failures) console.log(`  FAIL ${f.name}: ${f.reason}`);
  process.exit(1);
}
