import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { isRealComputerUseProducerInstalled } from "../packages/desktop/scripts/computer-use-producer.mjs";
import {
  hasVendoredWindowsCuaHelper,
  resolveVendoredWindowsCuaHelperNodeModulesRoot,
} from "../packages/desktop/scripts/zcode-cua-runtime-vendor.mjs";
import { stageSharpIntoBundledAgents } from "../packages/desktop/scripts/sharp-package-assets.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");

export function stageDevCuaPluginRuntime({
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  desktopPackageRoot = resolve(repositoryRoot, "packages", "desktop"),
  pluginRoot = resolve(repositoryRoot, "apps", "zcode-cli", "packages", "zcode-cua-plugin"),
} = {}) {
  if (env.ZCODE_CUA_DEV_MODE !== "1") return [];
  // 开源占位包不提供 Computer Use 原生能力，也不随附 Sharp：没有真实 producer 时不暂存。
  if (!isRealComputerUseProducerInstalled({ desktopPackageRoot })) return [];

  const manifestPath = resolve(pluginRoot, ".zcode-plugin", "plugin.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `[stage-dev-cua-plugin-runtime] CUA plugin manifest is missing: ${manifestPath}`,
    );
  }

  // 修复原因：sync:cache 过去只把 Sharp 写入最终缓存，桌面重启时 bootstrap
  // 会用源码 plugin 原子替换该缓存并删除 Sharp。先补全 CUA filesystem seed source，
  // 才能让每次重建都得到可独立加载原生依赖的 CUA plugin；Browser Use 只提供
  // shared node_repl host，不再作为 CUA native 依赖的解析根目录。
  return stageSharpIntoBundledAgents({
    desktopPackageRoot,
    glmDir: pluginRoot,
    targetPlatform: {
      os: platform,
      arch,
      key: `${platform}-${arch}`,
    },
  });
}

// 开源占位 producer + vendored 官方 Windows 运行时：dev 下的 node_repl 宿主与 CUA 插件
// 同样需要 sharp 原生闭包，否则真实对话触发截图时会报 Cannot find module 'sharp'。
export function stageVendoredWindowsCuaSharp({
  repoRoot = repositoryRoot,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  if (platform !== "win32" || !hasVendoredWindowsCuaHelper({ repoRoot, arch })) return [];
  const sourceNodeModulesRoot = resolveVendoredWindowsCuaHelperNodeModulesRoot({ repoRoot, arch });
  if (!sourceNodeModulesRoot) return [];
  const desktopPackageRoot = resolve(repoRoot, "packages", "desktop");
  const targetDirs = [
    resolve(
      desktopPackageRoot,
      "bundled-agents",
      `${platform}-${arch}`,
      "glm",
      "packages",
      "node-repl-host",
    ),
    resolve(repoRoot, "apps", "zcode-cli", "packages", "zcode-cua-plugin"),
  ];
  return targetDirs.flatMap((glmDir) =>
    stageSharpIntoBundledAgents({
      desktopPackageRoot,
      glmDir,
      targetPlatform: { os: platform, arch, key: `${platform}-${arch}` },
      sourceNodeModulesRoot,
    }),
  );
}
