#!/usr/bin/env node
// 把「保留的官方插件」从仓库导出为标准可分发 ZIP。
//
// 用途：内网部署时插件不在安装包里，由管理员上传到服务端插件市场，客户端自行安装。
// 因此每个 ZIP 必须能被 Server-V2 的 reactor/pluginmarket.Parse 接受，并且装上后
// 真正可用（MCP runtime、assets、node_modules 都在）。
//
// 打包口径：
//   - 清单 .zcode-plugin/plugin.json 与它声明的 skills/commands/agents/hooks/mcpServers/ui
//     对应的目录整棵拷贝；
//   - requiredSeedPaths 逐条校验存在性，缺一条就拒绝打包（残缺包比缺包更难排查）；
//   - runtimeTopLevelPaths（node_modules / assets / payload / mcp / references）一并拷贝；
//   - 排除源码与构建输入：src/ test/ tests/ e2e/ dist-types/ scripts/（除非 manifest 声明）、
//     *.ts、tsconfig.json、package.json（保留清单为准）。
//
// 用法：
//   node scripts/export-bundled-plugins.mjs --out <目录> [--only name1,name2]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ROOT = join(repoRoot, "apps", "zcode-cli");
const PKGS = join(CLI_ROOT, "packages");

// ── 参数 ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
if (outIdx < 0) {
  console.error("用法: node scripts/export-bundled-plugins.mjs --out <目录> [--only a,b]");
  process.exit(1);
}
const outDir = resolve(args[outIdx + 1]);
const onlyIdx = args.indexOf("--only");
const only = onlyIdx >= 0 ? new Set(args[onlyIdx + 1].split(",").map((s) => s.trim())) : null;
const excludeIdx = args.indexOf("--exclude");
const exclude =
  excludeIdx >= 0 ? new Set(args[excludeIdx + 1].split(",").map((s) => s.trim())) : new Set();

// 插件定义是单一事实来源，直接取运行时值，避免手抄漂移。
// 本脚本用 tsx 运行（pnpm exec tsx），才能直接 import TS 源。
const { OFFICIAL_PLUGIN_DEFINITIONS } = await import(
  pathToFileURL(join(PKGS, "bootstrap", "src", "app", "official-plugin-definitions.ts")).href
);

// 2026-12-09：这 9 个插件已从内置注册表移出，改由企业服务端市场分发。
// 它们不在 OFFICIAL_PLUGIN_DEFINITIONS 里了，但仍要能导出 ZIP，所以在这里维护打包规格。
// 口径与移出前一致（requiredSeedPaths / runtimeTopLevelPaths 原样保留），
// 少一条 requiredSeedPaths 就会导出残缺包，seed 会在远端静默降级。
const EXTRACTED_PLUGIN_DEFINITIONS = [
  {
    name: "visualize",
    version: "0.1.2",
    displayName: "Visualize",
    displayNameZh: "交互视图",
    descriptionZh: "在对话中创建交互图表、解释和设计预览。",
    category: "productivity",
    requiredSeedPaths: [
      "skills/visualize/SKILL.md",
      "skills/visualize/references/api.md",
      "skills/visualize/references/styles.md",
      "skills/visualize/tweak.md",
      "skills/visualize/LICENSE.md",
      "skills/visualize/scripts/render.py",
      "skills/visualize/assets/visualize.css",
      "skills/visualize/assets/visualize.html",
      "skills/visualize/assets/calendar.js",
      "skills/visualize/assets/runtime-manifest.json",
      "skills/visualize/scripts/vendor.py",
      "skills/visualize/assets/vendor/manifest.json",
      "skills/visualize/assets/vendor/floating-ui-core-1.7.3.min.js",
      "skills/visualize/assets/vendor/floating-ui-core-1.7.3.min.js.LICENSE",
      "skills/visualize/assets/vendor/floating-ui-dom-1.7.4.min.js",
      "skills/visualize/assets/vendor/floating-ui-dom-1.7.4.min.js.LICENSE",
      "skills/visualize/assets/vendor/lucide-1.17.0.js",
      "skills/visualize/assets/vendor/lucide-1.17.0.js.LICENSE",
      "skills/visualize/assets/vendor/d3-7.9.0.min.js",
      "skills/visualize/assets/vendor/d3-7.9.0.min.js.LICENSE",
      "skills/visualize/widgets/calendar.md",
      "skills/visualize/examples/calendar.html",
      "skills/visualize/assets/standalone-host-bridge.js",
      "skills/visualize/assets/standalone-shell.js",
    ],
    rootCandidates: ["packages/visualize-plugin"],
  },
  {
    name: "obsidian",
    version: "0.1.2",
    displayName: "Obsidian",
    displayNameZh: "Obsidian 笔记",
    descriptionZh:
      "Obsidian 笔记创作技能集：markdown 编辑、excalidraw 图表、json-canvas 画布、mermaid 可视化与 bases 数据库。",
    category: "productivity",
    requiredSeedPaths: [
      "skills/defuddle/SKILL.md",
      "skills/excalidraw-diagram/SKILL.md",
      "skills/json-canvas/SKILL.md",
      "skills/knap/SKILL.md",
      "skills/mermaid-visualizer/SKILL.md",
      "skills/obsidian-bases/SKILL.md",
      "skills/obsidian-cli/SKILL.md",
      "skills/obsidian-markdown/SKILL.md",
      "skills/setup/SKILL.md",
    ],
    rootCandidates: ["packages/obsidian-plugin"],
  },
  {
    name: "accounting-and-reporting",
    version: "0.1.1",
    displayName: "Accounting & Reporting",
    displayNameZh: "财务核算与报告",
    descriptionZh:
      "企业财务核算与报告技能集：科目映射、底稿审计、财务报告、台账对账、月结复核、报表渲染、勾稽检查与 xlsx 编制。",
    category: "productivity",
    requiredSeedPaths: [
      "skills/account-mapping/SKILL.md",
      "skills/audit-xls/SKILL.md",
      "skills/financial-reporting/SKILL.md",
      "skills/ledger-reconciliation/SKILL.md",
      "skills/month-end-close-review/SKILL.md",
      "skills/report-render/SKILL.md",
      "skills/statement-consistency-check/SKILL.md",
      "skills/xlsx-author/SKILL.md",
    ],
    rootCandidates: ["packages/accounting-and-reporting-plugin"],
  },
  {
    name: "research",
    version: "0.1.0",
    displayName: "Research",
    displayNameZh: "自主研究",
    descriptionZh:
      "自主研究方法与纪律：实验循环、主题调研、量化分析、对比评测、根因排查、消融实验、论文复现、论文写作与引用校验。",
    category: "productivity",
    // arxiv 子技能直接 curl arxiv.org / semanticscholar，内网不可达，不随包分发。
    requiredSeedPaths: ["skills/super-research/SKILL.md"],
    rootCandidates: ["packages/research-plugin"],
  },
  {
    name: "analytics",
    version: "0.1.0",
    displayName: "Analytics",
    displayNameZh: "经营分析",
    descriptionZh:
      "产品与经营分析技能集：数据质量核查、KPI 框架设计、指标波动诊断与看板搭建（BI 平台 / HTML / Streamlit）。",
    category: "productivity",
    requiredSeedPaths: [
      "skills/analyze-data-quality/SKILL.md",
      "skills/design-kpis/SKILL.md",
      "skills/metric-diagnostics/SKILL.md",
      "skills/build-dashboard/SKILL.md",
    ],
    rootCandidates: ["packages/analytics-plugin"],
  },
  {
    name: "file-tools",
    version: "0.1.0",
    displayName: "File Tools",
    displayNameZh: "文件解析工具",
    descriptionZh: "解析 Word/PDF/Office 文档并做定向文本修补，引擎全部离线内置。",
    category: "productivity",
    requiredSeedPaths: ["dist/mcp/server.js", "dist/mcp/pdf.worker.mjs"],
    rootCandidates: ["packages/file-tools-plugin"],
    runtimeTopLevelPaths: ["assets"],
  },
  {
    name: "ocr-tools",
    version: "0.1.0",
    displayName: "OCR Tools",
    displayNameZh: "扫描件识别工具",
    descriptionZh: "离线识别图片与扫描件 PDF 中的中英文文字（PP-OCR）。",
    category: "productivity",
    requiredSeedPaths: ["dist/mcp/server.js"],
    rootCandidates: ["packages/ocr-tools-plugin"],
    runtimeTopLevelPaths: [],
  },
  {
    name: "dwg-tools",
    version: "0.1.0",
    displayName: "DWG Tools",
    displayNameZh: "图纸解析工具",
    descriptionZh: "解析 DWG 图纸的文本、尺寸、标准引用与符号连接拓扑，并支持结构化修改。",
    category: "productivity",
    requiredSeedPaths: ["dist/mcp/server.js"],
    rootCandidates: ["packages/dwg-tools-plugin"],
    runtimeTopLevelPaths: ["assets"],
  },
  {
    name: "zcode-mcp-app-dev",
    version: "0.1.1",
    displayName: "MCP App Dev",
    displayNameZh: "MCP 应用开发",
    descriptionZh: "使用官方 SDK 开发 Reactor MCP App，附宿主扩展约定与独立构建指引。",
    category: "developer-tools",
    requiredSeedPaths: ["skills/developing-mcp-apps/SKILL.md"],
    rootCandidates: ["packages/zcode-mcp-app-dev-plugin"],
  },
];

/** 定义里的 rootCandidates 有两种基准：手写用 packages/x，vendor 用 x。两种都试。 */
function resolveRoot(cands) {
  for (const c of cands) {
    for (const base of [CLI_ROOT, PKGS]) {
      const p = join(base, c);
      if (existsSync(p)) return p;
    }
  }
  return null;
}

// 源码与构建输入：不进分发包。
const EXCLUDE_DIRS = new Set([
  "src",
  "test",
  "tests",
  "e2e",
  "dist-types",
  ".git",
  "__pycache__",
  ".pytest_cache",
]);
const EXCLUDE_FILES = new Set([
  "tsconfig.json",
  "tsconfig.build.json",
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "UPSTREAM.md",
  ".gitignore",
  ".npmignore",
  ".eslintrc",
  ".eslintrc.json",
]);

/**
 * 判断某个顶层条目是否要整棵拷贝。
 *
 * 顺序：manifest 声明优先 → runtimeTopLevelPaths → 白名单。
 * scripts/ 是特例：只在 manifest 显式声明，或 requiredSeedPaths 里出现过时才拷
 * （四件套的 zcode_libreoffice.py 在 scripts/ 下，必须进包）。
 *
 * node_modules 一律排除：各插件的 dist 是 esbuild 打包产物（已内联依赖），
 * 仓库里的 node_modules 是 pnpm 符号链接农场，跨机器拷贝既会失效也会拖垮压缩。
 * 唯一的例外是 computer-use —— 它的 manifest 靠 runtimeTopLevelPaths 显式声明
 * node_modules（sharp 原生二进制必须随包），由调用方在 runtimeTop 里放行。
 */
function shouldCopyTopLevel(entry, ctx) {
  if (entry === "node_modules") return ctx.runtimeTop.has("node_modules");
  if (EXCLUDE_DIRS.has(entry) || EXCLUDE_FILES.has(entry)) {
    return ctx.seedMentions.has(entry) || ctx.manifestDeclares.has(entry);
  }
  if (ctx.manifestDeclares.has(entry)) return true;
  if (ctx.runtimeTop.has(entry)) return true;
  if (ctx.seedMentions.has(entry)) return true;
  return ["skills", "commands", "agents", "hooks", "docs", "dist", "assets", "mcp", "payload", "references", "scripts", "templates", "output-styles"].includes(entry);
}

function walkFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === ".git") continue;
    const abs = join(dir, entry);
    const st = statSync(abs);
    if (st.isDirectory()) out.push(...walkFiles(abs, base));
    else out.push(relative(base, abs).split("\\").join("/"));
  }
  return out;
}

function zipDir(srcDir, zipPath) {
  // 不用 PowerShell 的 Compress-Archive：它写的是反斜杠路径（`.zcode-plugin\plugin.json`），
  // 而服务端 reactor/pluginmarket.Parse 明确拒绝反斜杠条目（防路径穿越），26 个包会全部
  // 上传失败。Python 的 zipfile 按 POSIX 规范写正斜杠，且本机已有 Python。
  rmSync(zipPath, { force: true });
  const script = `
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk(src):
        for f in sorted(files):
            full = os.path.join(root, f)
            arc = os.path.relpath(full, src).replace(os.sep, "/")
            z.write(full, arc)
`;
  execFileSync("python", ["-c", script, srcDir, zipPath], { stdio: "pipe" });
}

mkdirSync(outDir, { recursive: true });
// 临时目录放系统 temp：放输出目录里会被后续 rmSync 卡住（Windows 删不掉深层符号链接），
// 也会把中间产物暴露给使用导出目录的人。
const work = join(tmpdir(), `reactor-plugin-export-${process.pid}`);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

const manifest = [];
let ok = 0;
const failures = [];

// 已移出内置的插件不在注册表里，导出时按 EXTRACTED_PLUGIN_DEFINITIONS 的扁平字段补规格。
const ALL_DEFINITIONS = [
  ...OFFICIAL_PLUGIN_DEFINITIONS,
  ...EXTRACTED_PLUGIN_DEFINITIONS.map((def) => ({
    ...def,
    listing: {
      displayName: def.displayName,
      displayName_i18n: { "zh-CN": def.displayNameZh },
      description_i18n: { "zh-CN": def.descriptionZh },
      category: def.category,
      author: { name: "Reactor官方" },
    },
  })),
];

for (const def of ALL_DEFINITIONS) {
  if (only && !only.has(def.name)) continue;
  if (exclude.has(def.name)) continue;

  const root = resolveRoot(def.rootCandidates);
  if (!root) {
    failures.push({ name: def.name, reason: "插件目录不存在" });
    continue;
  }

  const manifestPath = join(root, ".zcode-plugin", "plugin.json");
  if (!existsSync(manifestPath)) {
    failures.push({ name: def.name, reason: "缺少 .zcode-plugin/plugin.json" });
    continue;
  }
  const plugin = JSON.parse(readFileSync(manifestPath, "utf8"));

  // requiredSeedPaths 逐条校验：缺一条就拒绝，避免导出残缺包。
  const seeds = def.requiredSeedPaths ?? [];
  const missing = seeds.filter((s) => !existsSync(join(root, s)));
  if (missing.length) {
    failures.push({ name: def.name, reason: `requiredSeedPaths 缺失: ${missing.join(", ")}` });
    continue;
  }

  const seedMentions = new Set(seeds.map((s) => s.split("/")[0]));
  const runtimeTop = new Set(def.runtimeTopLevelPaths ?? []);
  const manifestDeclares = new Set(
    ["skills", "commands", "agents", "hooks", "output-styles", "templates"].filter(
      (k) => plugin[k],
    ),
  );
  if (plugin.mcpServers) manifestDeclares.add(".mcp.json");
  if (plugin.ui) manifestDeclares.add("dist");
  const ctx = { seedMentions, runtimeTop, manifestDeclares };

  // 组装到临时目录：<work>/<name>/...
  const stage = join(work, def.name);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  let copied = 0;
  for (const entry of readdirSync(root)) {
    if (!shouldCopyTopLevel(entry, ctx)) continue;
    const from = join(root, entry);
    if (statSync(from).isDirectory()) {
      cpSync(from, join(stage, entry), { recursive: true });
      copied += walkFiles(join(stage, entry)).length;
    } else {
      cpSync(from, join(stage, entry));
      copied += 1;
    }
  }

  // 清单必须存在且是最终版本。
  cpSync(manifestPath, join(stage, ".zcode-plugin", "plugin.json"));
  if (existsSync(join(root, ".mcp.json")) && !existsSync(join(stage, ".mcp.json"))) {
    cpSync(join(root, ".mcp.json"), join(stage, ".mcp.json"));
  }

  const zipPath = join(outDir, `${def.name}-${def.version}.zip`);
  zipDir(stage, zipPath);
  const bytes = readFileSync(zipPath);
  const sha = createHash("sha256").update(bytes).digest("hex");

  manifest.push({
    name: def.name,
    version: def.version,
    file: `${def.name}-${def.version}.zip`,
    sizeBytes: bytes.length,
    sha256: sha,
    files: copied,
    displayName: def.listing?.displayName ?? def.name,
    displayNameZh: def.listing?.displayName_i18n?.["zh-CN"] ?? def.listing?.displayName ?? def.name,
    // 包内 plugin.json 的 description 是英文；上传脚本用这条中文介绍覆盖服务端展示文案。
    descriptionZh: def.listing?.description_i18n?.["zh-CN"] ?? null,
    category: def.listing?.category ?? null,
    author: def.listing?.author?.name ?? null,
  });
  ok += 1;
  console.log(`OK   ${def.name.padEnd(26)} ${def.version.padEnd(8)} ${String(copied).padStart(5)} files  ${(bytes.length / 1024).toFixed(0).padStart(6)} KB`);
}

rmSync(work, { recursive: true, force: true });

writeFileSync(
  join(outDir, "manifest.json"),
  `${JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      source: "Reactor-Work official-plugin-definitions",
      count: manifest.length,
      plugins: manifest.sort((a, b) => a.name.localeCompare(b.name)),
    },
    null,
    2,
  )}\n`,
);

console.log(`\n导出完成: ${ok} 个插件 -> ${outDir}`);
if (failures.length) {
  console.log(`\n失败 ${failures.length} 个:`);
  for (const f of failures) console.log(`  FAIL ${f.name}: ${f.reason}`);
  process.exit(1);
}
