/**
 * 用户级数据目录名（工程运行时的本地副本）。
 *
 * 为什么不直接 import `@zcode/shared`：工程 MCP 服务由 CLI 以独立进程启动
 * （`process.execPath` + `mcp-server-main.js`），而 `@zcode/shared` 的 exports 指向
 * TS 源码，独立进程解析不到 —— 服务一启动就 ERR_MODULE_NOT_FOUND，模型侧因此
 * 完全看不到 `mcp__engineering__run_engineering_script` 等 5 个工具。
 *
 * 值必须与 `packages/shared/src/user-data-dir.ts` 的 `USER_DATA_DIR_NAME` 一致；
 * 该文件已把「刻意不依赖本包的副本」列为约定，改名时两处同步。
 */
export const USER_DATA_DIR_NAME = ".reactor";
