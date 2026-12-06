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
 * 只有 Renderer 在用户点「登录」且协议发生变化时写一次（经 IPC 落到 Host）。
 * Host 侧只读不写，避免"日志说 A、磁盘是 B"的分叉。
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
 * 当前生效的协议模式。优先级：运行时 env > marker > 构建期注入 > 默认 `legacy`。
 *
 * 四层的理由：
 * 1. **运行时 env**：运维/自动化测试临时覆盖，最高优先级。
 * 2. **marker**（`{数据根}/server-api.json`）：用户在登录页选的那一项。安装包到客户机器后
 *    用户改不了环境变量，这条是唯一能让客户自己选协议的通道。
 * 3. **构建期注入**（`ZCODE_SERVER_API`，由 `scripts/build-time-config.mjs` 写入）：
 *    发 V1.x 产品线时把默认值锁成 `legacy`，这样客户即使从没点过切换控件也连旧服务端。
 *    没注入（空串）= 跟随代码默认。
 * 4. **代码默认 `legacy`**：存量客户全部跑旧服务端，新装用户也不该被默认值带到一个
 *    可能还不存在的新服务端上。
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
