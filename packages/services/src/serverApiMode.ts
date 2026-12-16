/**
 * 企业服务端协议模式（旧 JWT / Server-V2）的磁盘读写。
 *
 * 纯语义在 `@zcode/shared` 的 `serverApiMode`，这里只做路径与 IO。
 *
 * ## 为什么是独立文件而不是设置项
 *
 * Host 在**进程启动时**按协议创建 service（两套实现的服务对象不同，不能中途互换）。
 * 设置项由 Host 启动后才加载，那时 service 已经建好了；只有落在数据根下的独立 marker
 * 能在 fork Host 之前被读到。与 `data-scope.json` 同一范式。
 *
 * ## 写者唯一
 *
 * 1.5 起客户端固定装配 Server-V2：Host 启动时若发现 marker 不是 `v2` 会直接改写成 `v2`
 * （见 node.ts）；登录页已无协议切换入口，不再由 Renderer 写这个文件。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEFAULT_REACTOR_SERVER_API_MODE,
  ZCODE_SERVER_API,
  ZCODE_SERVER_API_MARKER_FILE_NAME,
  parseZCodeServerApiMarkerFile,
  readReactorServerApiModeFromEnv,
  stringifyZCodeServerApiMarkerFile,
  type ReactorServerApiMode,
} from "@zcode/shared";

import { getZCodeDataRootDir } from "./paths.js";

/**
 * 协议 marker 路径：`{用户数据根}/server-api.json`。
 *
 * 刻意放在任何 `users/{scope}` 目录**之外**：协议是整台机器的选择，与登录的是哪个
 * 企业用户无关。放进用户命名空间会导致"换账号后协议莫名变了"。
 */
export function getZCodeServerApiMarkerFilePath(): string {
  return join(getZCodeDataRootDir(), ZCODE_SERVER_API_MARKER_FILE_NAME);
}

/**
 * 当前生效的协议模式。优先级：运行时 env > marker > 构建期注入 > 默认 `v2`。
 *
 * 1.5 起客户端不再按它选择实现（Host 无条件装配 Server-V2），保留读取只为
 * 诊断展示与把旧 marker 纠正回 `v2`。
 *
 * **不缓存**：Host 每次启动读一次即可，但测试与诊断需要在同一进程里看到写入后的新值；
 * 文件只有几十字节，读取代价可忽略。
 */
export function getReactorServerApiMode(): ReactorServerApiMode {
  const fromEnv = process.env.ZCODE_REACTOR_SERVER_API?.trim();
  if (fromEnv) return readReactorServerApiModeFromEnv(process.env);

  const markerPath = getZCodeServerApiMarkerFilePath();
  if (existsSync(markerPath)) {
    try {
      return parseZCodeServerApiMarkerFile(readFileSync(markerPath, "utf8")).api;
    } catch {
      // 文件读不出来 = 无法判断，继续往下走构建期默认；不为猜一个协议而让登录必然失败。
    }
  }

  // 构建期注入：空串表示「跟随代码默认」。
  if (ZCODE_SERVER_API) return ZCODE_SERVER_API;

  return DEFAULT_REACTOR_SERVER_API_MODE;
}

/** 原子写 marker（tmp + rename）：进程被 kill 的瞬间也不会留下半个 JSON。 */
export function writeReactorServerApiMode(api: ReactorServerApiMode): void {
  const markerPath = getZCodeServerApiMarkerFilePath();
  const temporaryPath = `${markerPath}.${process.pid}.tmp`;
  mkdirSync(getZCodeDataRootDir(), { recursive: true });
  try {
    writeFileSync(
      temporaryPath,
      stringifyZCodeServerApiMarkerFile({ api, updatedAt: new Date().toISOString() }),
      "utf8",
    );
    renameSync(temporaryPath, markerPath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}
