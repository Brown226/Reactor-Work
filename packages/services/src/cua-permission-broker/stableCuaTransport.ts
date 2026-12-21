import { randomBytes } from "node:crypto";
import { mintBrokerSocketPath } from "@zcode/zcode-cua/broker";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { resolveWindowsCuaRuntime } from "#src/cua-permission-broker/windowsCuaDevRuntime.js";

const logger = createServiceLogger("stable-cua-transport");

export interface StableCuaWinRecipe {
  command: string;
  entryPath: string;
  root: string;
  addonPath: string;
  commandEnv: Record<string, string>;
}

let stablePipeName: string | null = null;
let recipePromise: Promise<StableCuaWinRecipe | null> | null = null;
let recipeFailureLogged = false;

export function getStableCuaPipeName(): string {
  // Windows 官方 CUA 运行时只认命名管道；占位包 @zcode/zcode-cua 的
  // mintBrokerSocketPath 会返回磁盘路径（...\Temp\zcode-cua-broker-*.sock），
  // 导致 Helper 无法监听、node_repl 侧连接永远 not accepting。这里按官方格式自造。
  stablePipeName ??=
    process.platform === "win32"
      ? `\\\\.\\pipe\\zcode-cua-helper-${randomBytes(8).toString("hex")}`
      : mintBrokerSocketPath({ env: process.env });
  return stablePipeName;
}

export function resolveStableCuaWinRecipe(): Promise<StableCuaWinRecipe | null> {
  recipePromise ??= resolveWindowsCuaRuntime()
    .then((runtime) => ({
      command: runtime.command,
      entryPath: runtime.entryPath,
      root: runtime.root,
      addonPath: runtime.addonPath,
      commandEnv: runtime.commandEnv,
    }))
    .catch((error: unknown) => {
      if (!recipeFailureLogged) {
        recipeFailureLogged = true;
        logger.warn(
          undefined,
          `Windows CUA helper recipe unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      recipePromise = null;
      return null;
    });
  return recipePromise;
}

export function __resetStableCuaTransportForTest(): void {
  stablePipeName = null;
  recipePromise = null;
  recipeFailureLogged = false;
}
