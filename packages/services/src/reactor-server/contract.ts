/**
 * reactor-server 对外契约：桌面端只通过这里使用 Server-V2 的认证与 Agent API。
 *
 * 状态所有权：
 * - token 由调用方（host）持久化到 ICredentialService，本模块不落盘；
 * - 回环登录每次只处理一个回调，成功后立即关闭本地 HTTP 服务；
 * - API Key 只通过 createModelKey 返回一次，调用方必须写入凭据库。
 */
import type {
  ServerV2Client,
  ServerV2DesktopPolicy,
  ServerV2ModelCatalog,
  ServerV2ResolvedResources,
  ServerV2Tokens,
  ServerV2User,
} from "./serverV2Client.js";

export interface ServerV2LoopbackLoginInput {
  readonly serverUrl: string;
  readonly openExternal: (url: string) => Promise<void> | void;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ServerV2ModelKey {
  readonly id: string;
  readonly apiKey: string;
}

export interface ServerV2DesktopContract {
  /** 浏览器 OAuth 2.1 + PKCE 回环登录；成功后返回可持久化的 token 对。 */
  login(input: ServerV2LoopbackLoginInput): Promise<ServerV2Tokens>;
  /** 刷新失败必须由调用方要求重新登录，不允许静默降级。 */
  refresh(serverUrl: string, refreshToken: string): Promise<ServerV2Tokens>;
  revoke(serverUrl: string, token: string): Promise<void>;
  /** 只创建 model:invoke 的长期密钥；apiKey 只返回一次。 */
  createModelKey(accessToken: string, name?: string): Promise<ServerV2ModelKey>;
  profile(accessToken: string): Promise<ServerV2User>;
  models(accessToken: string): Promise<ServerV2ModelCatalog>;
  rules(accessToken: string): Promise<{ version?: string; rules: readonly Record<string, unknown>[] }>;
  resolveResources(accessToken: string, input?: Record<string, unknown>): Promise<ServerV2ResolvedResources>;
  desktopPolicy(accessToken: string): Promise<{ policy: ServerV2DesktopPolicy }>;
  client(serverUrl: string): ServerV2Client;
}
