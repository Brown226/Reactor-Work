import type { AnalyticsPort } from "@zcode/contracts";
import { zcodeAnalyticsAskResultSchema, zcodeProtocolMethods } from "@zcode/shared";

import {
  protocolTraceFromTraceContext,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

const ANALYTICS_ASK_TIMEOUT_MS = 120_000;

/** 把 AnalyticsAsk 工具调用转成 Host 反向请求；Server-V2 地址与令牌只在 Host 侧持有。 */
export function createProtocolAnalyticsPort(
  context: ZCodeProtocolAgentServerContext,
): AnalyticsPort {
  return {
    async ask(input, options) {
      options.signal.throwIfAborted();
      const trace = options.trace ? protocolTraceFromTraceContext(options.trace) : undefined;
      const result = await context.requestClient(
        zcodeProtocolMethods.analyticsAsk,
        input,
        zcodeAnalyticsAskResultSchema,
        { signal: options.signal, trace, timeoutMs: ANALYTICS_ASK_TIMEOUT_MS },
      );
      options.signal.throwIfAborted();
      return result;
    },
  };
}
