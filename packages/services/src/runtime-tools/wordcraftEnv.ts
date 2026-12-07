import { existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { externalResourceDir } from "@zcode/shared/node";
import { resolvePlatformScopedBundledToolRoots } from "./runtimeToolResolver.js";

/**
 * docx 编辑引擎（WordCraft CLI）的运行时解析。
 *
 * 资产由 `scripts/prepare-wordcraft-assets.mjs` staging，**只随 Windows 桌面版分发**：
 * `bundled-tools/win32-x64/wordcraft` → `resources/tools/wordcraft`
 * （见 docs/plugins/2026-11-25-wordcraft-docx-editing-engine.md §5.2）。
 *
 * 技能 `skills/docx/routes/edit.md` 靠 `wordcraft-cli` 命令或 `ZCODE_WORDCRAFT_CLI_PATH`
 * 找引擎；这里把资产目录翻译成后者并把目录并入 PATH，让技能里写的裸命令可用。
 * 找不到资产时不注入任何变量——技能按「引擎不可用」回退到 OOXML 手术路径，不阻断任务。
 *
 * 为什么不复用 `RUNTIME_TOOL_RUNTIME`：那张表由 `REMOTE_RUNTIME_TOOL_RUNTIME` 用
 * `satisfies Record<RuntimeToolId, …>` 约束，扩 id 会给远程部署表塞进一个永不使用的条目。
 * officeEngines 走的是同一套独立 patch 的路子。
 */

const WORDCRAFT_RESOURCE_DIR = "wordcraft";
const WORDCRAFT_BINARY_NAME = "wordcraft-cli";

export interface WordcraftEnvPatch {
  env: Record<string, string>;
  pathEntries: string[];
}

/**
 * CLI 候选链：显式 env > server runtime root > Electron resourcesPath > 平台域 bundled-tools（dev）。
 * 与 findRuntimeToolBinary / resolveOfficeEnginesRoot 同思路，便于三处行为一致。
 */
export function resolveWordcraftCliPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.ZCODE_WORDCRAFT_CLI_PATH?.trim();
  if (explicit && existsSync(explicit)) {
    return explicit;
  }

  const binaryName =
    process.platform === "win32" ? `${WORDCRAFT_BINARY_NAME}.exe` : WORDCRAFT_BINARY_NAME;
  const resourcesPath =
    typeof (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath === "string"
      ? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
      : null;
  const runtimeRoot = env.ZCODE_SERVER_RUNTIME_ROOT?.trim();
  // 单独取值再判空：直接写两遍调用，TS 无法把第一次的收窄结果带到第二次。
  const externalRoot = externalResourceDir(WORDCRAFT_RESOURCE_DIR);

  const candidates = [
    runtimeRoot ? resolvePath(runtimeRoot, "tools", WORDCRAFT_RESOURCE_DIR, binaryName) : null,
    resourcesPath ? resolvePath(resourcesPath, "tools", WORDCRAFT_RESOURCE_DIR, binaryName) : null,
    // 独立资源包（1.5.0 起）。
    externalRoot ? resolvePath(externalRoot, binaryName) : null,
    ...resolvePlatformScopedBundledToolRoots(import.meta.dirname).map((root) =>
      root ? resolvePath(root, WORDCRAFT_RESOURCE_DIR, binaryName) : null,
    ),
  ];

  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

export function buildWordcraftEnvPatch(
  baseEnv: NodeJS.ProcessEnv = process.env,
): WordcraftEnvPatch {
  const cliPath = resolveWordcraftCliPath(baseEnv);
  if (!cliPath) {
    return { env: {}, pathEntries: [] };
  }
  return {
    env: { ZCODE_WORDCRAFT_CLI_PATH: cliPath },
    // 追加 CLI 所在目录，技能里的 `wordcraft-cli` 裸命令才解析得到（打包态不在系统 PATH）。
    pathEntries: [resolvePath(cliPath, "..")],
  };
}
