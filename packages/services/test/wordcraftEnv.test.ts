import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildWordcraftEnvPatch,
  resolveWordcraftCliPath,
} from "../src/runtime-tools/wordcraftEnv.js";

const temporaryDirectories: string[] = [];
const repoRoot = join(import.meta.dirname, "..", "..", "..");

function createTemporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "zcode-wordcraft-env-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("wordcraft 引擎解析", () => {
  it("显式 ZCODE_WORDCRAFT_CLI_PATH 命中时同时注入 env 与所在目录", () => {
    const directory = createTemporaryDirectory();
    const cliPath = join(directory, "wordcraft-cli.exe");
    writeFileSync(cliPath, "stub");

    const patch = buildWordcraftEnvPatch({ ZCODE_WORDCRAFT_CLI_PATH: cliPath });

    expect(patch.env.ZCODE_WORDCRAFT_CLI_PATH).toBe(cliPath);
    // 目录必须并进 PATH，否则技能里的 `wordcraft-cli` 裸命令在打包态解析不到。
    expect(patch.pathEntries).toEqual([directory]);
  });

  it("显式路径不存在时不采用，也不把它当成可用引擎", () => {
    const missing = join(tmpdir(), "zcode-no-such-wordcraft", "wordcraft-cli.exe");

    const patch = buildWordcraftEnvPatch({ ZCODE_WORDCRAFT_CLI_PATH: missing });

    expect(patch.env.ZCODE_WORDCRAFT_CLI_PATH).not.toBe(missing);
  });

  it("解析结果一定是真实存在的文件，不会返回凭空拼出的候选", () => {
    const cliPath = resolveWordcraftCliPath({});
    if (cliPath === null) return; // 未 staging 的环境合法返回 null，技能回退旧路径

    expect(existsSync(cliPath)).toBe(true);
  });

  it("env 与 pathEntries 同进同退，不出现只注入一半的状态", () => {
    for (const env of [{}, { ZCODE_SERVER_RUNTIME_ROOT: join(tmpdir(), "zcode-absent-runtime") }]) {
      const patch = buildWordcraftEnvPatch(env);
      expect(Boolean(patch.env.ZCODE_WORDCRAFT_CLI_PATH)).toBe(patch.pathEntries.length === 1);
    }
  });

  it("开发态已 staging 时应命中 bundled-tools 里的 CLI（证明候选链真的接上了）", () => {
    const stagedCliPath = join(
      repoRoot,
      "packages",
      "desktop",
      "bundled-tools",
      "win32-x64",
      "wordcraft",
      "wordcraft-cli.exe",
    );
    if (!existsSync(stagedCliPath)) return; // CI 未 staging 时跳过

    expect(resolveWordcraftCliPath({})).toBe(stagedCliPath);
  });
});
