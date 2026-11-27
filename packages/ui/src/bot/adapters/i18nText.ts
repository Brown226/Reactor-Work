/**
 * [本地定制] `t()` 的类型化转发。
 *
 * 为什么需要：`vendor/ds-bot-client/i18n.js` 是上游移植的纯 JS，在
 * `vendor-shims.d.ts` 里只能按**模块名**（`@/bot/...`）声明 ambient 类型。
 * 但 WDIO 的 E2E 运行时没有 `@/` 别名解析，适配层只能用相对路径 import，
 * 于是类型与运行时两边对不上。
 *
 * 这里做一个 TS 转发：适配层统一从本文件取 `t`，类型由这里给出，
 * 运行时仍是同一条相对路径。
 */
// @ts-expect-error 上游 JS 无类型声明；本文件负责把它收敛成 `(key, params) => string`。
import { t as upstreamT } from "../vendor/ds-bot-client/i18n.js";

/** 取一条界面文案；缺字典时上游返回 key 本身。 */
export const t = upstreamT as (key: string, params?: Record<string, string | number>) => string;
