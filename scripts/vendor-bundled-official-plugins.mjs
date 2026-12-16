#!/usr/bin/env node
// 把第一档官方插件从 CDN vendor 进仓库，做成 bundled（随安装包）内容插件，
// 并生成四个构建/seed 登记点消费的片段。
//
// 单一事实来源：scripts/bundled-official-plugins.json（名字/版本/sha256/url/listing）。
// 重新 vendor：node scripts/vendor-bundled-official-plugins.mjs --from <已解压目录>
//   <已解压目录>/<name>/<name> 为 zip 顶层目录；不带 --from 时示例走 CDN 下载+校验。
// 产物：
//   apps/zcode-cli/packages/bootstrap/src/app/vendored-official-plugin-definitions.generated.ts
//   apps/zcode-cli/packages/cli/scripts/vendored-official-plugin-assets.generated.mjs
//   packages/desktop/scripts/vendored-official-plugin-packages.generated.mjs
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const plugins = JSON.parse(
  readFileSync(join(repoRoot, "scripts", "bundled-official-plugins.json"), "utf8"),
);
const args = process.argv.slice(2);
const fromIdx = args.indexOf("--from");
const fromRoot = fromIdx >= 0 ? resolve(args[fromIdx + 1]) : null;
const pkgRoot = join(repoRoot, "apps", "zcode-cli", "packages");
const RUNTIME_EXTRA_DIRS = new Set(["payload", "references", "mcp"]);
const EXTRA_SEED_FILES = [
  ".mcp.json",
  "dist/server.mjs",
  "dist/ui/panel.html",
  "payload/.mcp.json",
  "payload/dist/mcp/server.js",
  "payload/hooks/hooks.json",
];

function walkFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git") continue;
    const abs = join(dir, entry);
    const st = statSync(abs);
    if (st.isDirectory()) out.push(...walkFiles(abs, base));
    else out.push(abs.slice(base.length + 1).split("\\").join("/"));
  }
  return out;
}

function fetchAndExtract(p) {
  if (!p.url) {
    throw new Error(
      `[vendor] ${p.name} 未配置插件源 URL（官方 cdn-zcode.z.ai 已留空占位）；` +
        `请使用 --from <已解压目录>，或先在 scripts/bundled-official-plugins.json 填写内网源`,
    );
  }
  const tmp = join(repoRoot, ".tmp-vendor", p.name);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const zip = join(tmp, `${p.name}.zip`);
  console.log(`[vendor] downloading ${p.name} ${p.version} ...`);
  execFileSync(
    "powershell",
    ["-NoProfile", "-Command", `Invoke-WebRequest -Uri '${p.url}' -OutFile '${zip}' -UseBasicParsing`],
    { stdio: "inherit" },
  );
  const hash = createHash("sha256").update(readFileSync(zip)).digest("hex");
  if (hash !== p.sha256) throw new Error(`sha256 mismatch for ${p.name}: ${hash} != ${p.sha256}`);
  execFileSync(
    "powershell",
    ["-NoProfile", "-Command", `Expand-Archive -Path '${zip}' -DestinationPath '${tmp}' -Force`],
    { stdio: "inherit" },
  );
  return join(tmp, p.name);
}

function ensureVendored(p) {
  const dest = join(pkgRoot, `${p.name}-plugin`);
  if (existsSync(join(dest, ".zcode-plugin", "plugin.json"))) return dest;
  let src;
  if (fromRoot) {
    src = join(fromRoot, p.name, p.name);
  } else {
    src = fetchAndExtract(p);
  }
  if (!existsSync(src)) throw new Error(`extract source missing: ${src}`);
  console.log(`[vendor] ${p.name} -> ${dest}`);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true });
  return dest;
}

function normalizeVendoredManifest(dest) {
  // CDN 有插件用 "mcpServers": "./.mcp.json"（字符串）指向外部文件；官方运行时
  // writeOfficialPluginRuntimeManifest 要求 mcpServers 必须是对象，否则抛
  // "Official plugin manifest has invalid mcpServers." 阻断整批 seed。这里内联展开。
  const manifestPath = join(dest, ".zcode-plugin", "plugin.json");
  const raw = readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(raw);
  if (typeof manifest.mcpServers === "string") {
    const rel = manifest.mcpServers.replace(/^\.\//, "");
    const externalPath = join(dest, ...rel.split("/"));
    if (existsSync(externalPath)) {
      const external = JSON.parse(readFileSync(externalPath, "utf8"));
      manifest.mcpServers =
        external && typeof external.mcpServers === "object" && external.mcpServers
          ? external.mcpServers
          : external;
    }
  }
  const normalizeText = (s) =>
    s
      .replaceAll("${CLAUDE_PLUGIN_ROOT}", "${ZCODE_PLUGIN_ROOT}")
      .replaceAll("${CLAUDE_PROJECT_DIR}", "${ZCODE_PROJECT_DIR}");
  const next = `${normalizeText(JSON.stringify(manifest, null, 2))}\n`;
  const mcpPath = join(dest, ".mcp.json");
  if (existsSync(mcpPath)) {
    const current = readFileSync(mcpPath, "utf8");
    const updated = normalizeText(current);
    if (updated !== current) writeFileSync(mcpPath, updated);
  }
  if (next !== raw) writeFileSync(manifestPath, next);
}

function computeSeedPaths(dest) {
  const files = walkFiles(dest);
  const lower = files.map((f) => f.toLowerCase());
  const seed = [];
  files.forEach((f, i) => {
    if (lower[i].endsWith("/skill.md") || lower[i] === "skill.md") seed.push(f);
  });
  for (const extra of EXTRA_SEED_FILES) {
    if (existsSync(join(dest, ...extra.split("/")))) seed.push(extra);
  }
  return [...new Set(seed)].sort();
}

function computeRuntimeTopLevel(dest) {
  return readdirSync(dest, { withFileTypes: true })
    .filter((d) => d.isDirectory() && RUNTIME_EXTRA_DIRS.has(d.name))
    .map((d) => d.name)
    .sort();
}

function defaultEnabled(p) {
  // 仅纯 skill/command 的内容型插件默认启用；带 mcp/ui/hook 的默认关闭，避免首启拉服务/注入工具。
  return p.componentTypes.every((c) => c === "skill" || c === "command");
}

const resolved = plugins.map((p) => {
  const dest = ensureVendored(p);
  normalizeVendoredManifest(dest);
  return {
    ...p,
    dirName: `${p.name}-plugin`,
    requiredSeedPaths: computeSeedPaths(dest),
    runtimeTopLevelPaths: computeRuntimeTopLevel(dest),
    defaultEnabled: defaultEnabled(p),
  };
});

const q = (v) => JSON.stringify(v);
const rootCandidates = (dirName) =>
  [0, 1, 2, 3].map((n) => `${"../".repeat(n)}${dirName}`).map((v) => (n => v)(0));

// ---- 1) bootstrap definitions 片段 ----
const defLines = resolved
  .map((p) => {
    const cand = [p.dirName, `../${p.dirName}`, `../../${p.dirName}`, `../../../${p.dirName}`];
    const rt =
      p.runtimeTopLevelPaths.length > 0
        ? `\n      runtimeTopLevelPaths: ${q(p.runtimeTopLevelPaths)},`
        : "";
    return `  {
    componentTypes: ${q(p.componentTypes)},
    defaultEnabled: ${p.defaultEnabled},
    listing: {
      author: { name: ${q(p.author)} },
      category: ${q(p.category)},
      displayName: ${q(p.displayName)},
      displayName_i18n: { "zh-CN": ${q(p.displayName_zh)} },
      icon: ${q(p.icon)},
      description_i18n: { en: ${q(p.description_en)}, "zh-CN": ${q(p.description_zh)} },
    },
    name: ${q(p.name)},
    requiredSeedPaths: ${JSON.stringify(p.requiredSeedPaths, null, 2).split("\n").join("\n    ")},
    rootCandidates: ${q(cand)},${rt}
    version: ${q(p.version)},
  },`;
  })
  .join("\n");
writeFileSync(
  join(repoRoot, "apps/zcode-cli/packages/bootstrap/src/app/vendored-official-plugin-definitions.generated.ts"),
  `// AUTO-GENERATED by scripts/vendor-bundled-official-plugins.mjs —— 请勿手改。
// 第一档随包官方插件（内容/预构建型）。定义源在 scripts/bundled-official-plugins.json。
import type { OfficialPluginDefinition } from "./official-plugin-definitions.js";

export const VENDORED_OFFICIAL_PLUGIN_DEFINITIONS: readonly OfficialPluginDefinition[] = [
${defLines}
];
`,
);

// ---- 2) SEA 采集片段 ----
const seaLines = resolved
  .map((p) => {
    const rt =
      p.runtimeTopLevelPaths.length > 0 ? `    runtimeTopLevelPaths: ${q(p.runtimeTopLevelPaths)},\n` : "";
    return `  {
    marketplace: "zcode-plugins-official",
    name: ${q(p.name)},
    requiresRuntime: false,
    requiredSeedPaths: ${JSON.stringify(p.requiredSeedPaths, null, 2).split("\n").join("\n    ")},
${rt}    rootPath: join("packages", ${q(p.dirName)}),
    version: ${q(p.version)},
  },`;
  })
  .join("\n");
writeFileSync(
  join(repoRoot, "apps/zcode-cli/packages/cli/scripts/vendored-official-plugin-assets.generated.mjs"),
  `// AUTO-GENERATED by scripts/vendor-bundled-official-plugins.mjs —— 请勿手改。
import { join } from "node:path";

export const vendoredOfficialSeaPlugins = [
${seaLines}
];
`,
);

// ---- 3) desktop staging 片段 ----
const deskLines = resolved
  .map((p) => {
    // 修复原因（2026-11-30）：desktop staging 片段原先漏了 runtimeTopLevelPaths，
    // 而 stageOfficialPlugins 只按该字段拷贝 payload/mcp/references 等额外顶层目录，
    // 导致 mimosa 的 payload/.mcp.json 等 requiredSeedPaths 一定缺失、桌面构建失败。
    // 与 bootstrap / SEA 两个片段保持一致输出。
    const rt =
      p.runtimeTopLevelPaths.length > 0
        ? `    runtimeTopLevelPaths: ${q(p.runtimeTopLevelPaths)},\n`
        : "";
    return `  {
    packageName: ${q(`@zcode/${p.dirName}`)},
    relativePath: ${q(`apps/zcode-cli/packages/${p.dirName}`)},
    requiresRuntime: false,
    requiredSeedPaths: ${JSON.stringify(p.requiredSeedPaths, null, 2).split("\n").join("\n    ")},
${rt}    stagedPath: ${q(`packages/${p.dirName}`)},
  },`;
  })
  .join("\n");
writeFileSync(
  join(repoRoot, "packages/desktop/scripts/vendored-official-plugin-packages.generated.mjs"),
  `// AUTO-GENERATED by scripts/vendor-bundled-official-plugins.mjs —— 请勿手改。
export const vendoredOfficialPluginPackages = [
${deskLines}
];
`,
);

console.log(
  `[vendor] generated 3 fragments for ${resolved.length} plugins; ` +
    `runtimeExtras: ` +
    resolved
      .filter((p) => p.runtimeTopLevelPaths.length)
      .map((p) => `${p.name}=[${p.runtimeTopLevelPaths.join(",")}]`)
      .join(" "),
);
