import type { ZCodeAnalyticsAskParams, ZCodeAnalyticsAskResult } from "@zcode/shared";
import type { TraceContext } from "../tracing/tracer.js";

export interface AnalyticsAskContext {
  signal: AbortSignal;
  trace?: TraceContext;
}

/** 宿主已登录企业服务端时注入；tool handler 不持有 Server-V2 地址或令牌。 */
export interface AnalyticsPort {
  ask(input: ZCodeAnalyticsAskParams, context: AnalyticsAskContext): Promise<ZCodeAnalyticsAskResult>;
}
