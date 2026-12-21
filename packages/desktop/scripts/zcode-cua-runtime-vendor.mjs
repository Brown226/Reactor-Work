import { existsSync } from "node:fs";
import { resolve } from "node:path";

// 官方闭源 Computer Use 运行时资产的受控 vendoring 目录。
// 这里固化的不是源码，而是官方 Windows 安装包中已发布、已签名的运行产物：
//   - @zcode/node-repl-host 0.7.2 的 MCP server bundle（内嵌真实 zcode-cua runtime）
//   - computer-use 插件 0.6.6 的 SDK/skill/docs
//   - resources/tools/cua-helper 的完整 Windows Helper 运行时（含 express/sharp 闭包）
// 开源导出树里的 packages/zcode-cua 是 fail-closed 占位包，不能用来生成这些产物；
// 构建/打包脚本通过本模块优先使用 vendored 官方资产，避免正式安装包退回占位实现。
const VENDOR_SEGMENTS = ["third-party", "zcode-cua-runtime"];
const NODE_REPL_HOST_BUNDLE_RELATIVE = ["node-repl-host", "dist", "mcp", "server.js"];
const NODE_REPL_HOST_BUILD_IDENTITY_RELATIVE = ["node-repl-host", "dist", "build-identity.json"];

export function resolveZcodeCuaRuntimeVendorRoot(repoRoot) {
  if (typeof repoRoot !== "string" || !repoRoot.trim()) {
    throw new Error("[zcode-cua-runtime-vendor] repoRoot is required");
  }
  return resolve(repoRoot, ...VENDOR_SEGMENTS);
}

export function resolveVendoredNodeReplHostBundlePath(repoRoot) {
  return resolve(resolveZcodeCuaRuntimeVendorRoot(repoRoot), ...NODE_REPL_HOST_BUNDLE_RELATIVE);
}

export function resolveVendoredNodeReplHostBuildIdentityPath(repoRoot) {
  return resolve(
    resolveZcodeCuaRuntimeVendorRoot(repoRoot),
    ...NODE_REPL_HOST_BUILD_IDENTITY_RELATIVE,
  );
}

export function hasVendoredNodeReplHostRuntime(repoRoot) {
  return existsSync(resolveVendoredNodeReplHostBundlePath(repoRoot));
}

export function resolveVendoredWindowsCuaHelperRoot({ repoRoot, arch = "x64" }) {
  return resolve(resolveZcodeCuaRuntimeVendorRoot(repoRoot), `win32-${arch}`, "cua-helper");
}

export function hasVendoredWindowsCuaHelper({ repoRoot, arch = "x64" }) {
  const root = resolveVendoredWindowsCuaHelperRoot({ repoRoot, arch });
  return (
    existsSync(resolve(root, "package.json")) &&
    existsSync(resolve(root, "runtime-manifest.json")) &&
    existsSync(resolve(root, "dist", "windows-helper.js")) &&
    existsSync(resolve(root, "build", "Release", "ax_native.node"))
  );
}

export function resolveVendoredWindowsCuaHelperNodeModulesRoot({ repoRoot, arch = "x64" }) {
  const nodeModulesRoot = resolve(
    resolveVendoredWindowsCuaHelperRoot({ repoRoot, arch }),
    "node_modules",
  );
  return existsSync(nodeModulesRoot) ? nodeModulesRoot : undefined;
}