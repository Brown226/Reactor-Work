import { homedir } from "node:os";
import { join } from "node:path";
import { ZCODE_PLUGIN_HOST_COMMAND } from "@zcode/contracts/plugins";
import {
  ZCODE_RUNTIME_ENV_KEY,
  buildZCodeToolEnvPassthroughEnv,
  normalizeZCodeRuntimeEnv,
  sanitizeZCodeRuntimeEnvInPlace,
} from "@zcode/shared/runtime-env";
import { USER_DATA_DIR_NAME } from "@zcode/shared/user-data-dir";
import { runPluginHostCommand } from "./plugin-host-command.js";

// Minimal entry for official plugin MCP hosts. Loading the full CLI bundle (`zcode.cjs`)
// keeps ~70-90 MiB of unrelated runtime modules resident in every plugin host process;
// this entry carries only env sanitization + the plugin-host bridge. Keep the env steps
// in sync with applyCliRuntimeEnvSanitization in ./env.ts without importing the shared barrel.
function applyPluginHostRuntimeEnv(
  env: Record<string, string | undefined>,
  argv: readonly string[] = process.argv,
): void {
  const toolEnvPassthrough = buildZCodeToolEnvPassthroughEnv(env);
  sanitizeZCodeRuntimeEnvInPlace(env);
  Object.assign(env, toolEnvPassthrough);
  const explicit = normalizeZCodeRuntimeEnv(env[ZCODE_RUNTIME_ENV_KEY]);
  const entrypoint = (argv[1] ?? "").replace(/\\/g, "/");
  env[ZCODE_RUNTIME_ENV_KEY] =
    explicit ??
    (entrypoint.endsWith(".ts") && entrypoint.includes("packages/cli/src")
      ? "development"
      : "production");
  if (env.ZCODE_STORAGE_DIR?.trim()) return;
  const explicitBeta = env.ZCODE_BETA === "1" || env.ZCODE_ENV === "beta";
  const invokedAsBeta = argv.some((arg) => /(^|[/\\])zcode-beta(?:$|\.)/u.test(arg));
  if (explicitBeta || invokedAsBeta) {
    env.ZCODE_STORAGE_DIR = join(homedir(), `${USER_DATA_DIR_NAME}-beta`);
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  applyPluginHostRuntimeEnv(process.env, process.argv);
  const serverArgs = argv[0] === ZCODE_PLUGIN_HOST_COMMAND ? argv.slice(1) : argv;
  process.exitCode = await runPluginHostCommand(
    {
      argv,
      stderr: process.stderr,
      stdin: process.stdin,
      stdout: process.stdout,
    },
    serverArgs,
  );
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});