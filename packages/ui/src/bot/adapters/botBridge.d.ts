/**
 * DS-Bot 视图 ↔ 宿主桥接层（`botBridge.js`）的类型声明。
 *
 * 实现是上游 `ds-bot/src/client/api.js` 的睿核智伴版本，保持 JS 以便上游整目录覆盖时
 * 不被类型细节绑住；调用方只需要这两个入口。
 */
export declare class BotCallError extends Error {
  code: string;
  readonly isRefusal: boolean;
}

/** 派发一个端点；失败抛 {@link BotCallError}（带 `code`）。 */
export declare function call(
  endpoint: string,
  payload?: unknown,
  signal?: AbortSignal,
): Promise<unknown>;

/** 订阅宿主广播；返回取消订阅函数。 */
export declare function openFeed(
  onEvent: (event: string, data: unknown) => void,
): () => void;
