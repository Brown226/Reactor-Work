import type { ICredentialService } from "../credential/credential.js";
import type { IProviderSettingsService } from "../model-provider/providerFacadeServices.js";
import type { AuditBatchRequest, AuditBatchResponse } from "./auditContract.js";
import type { BehaviorAuditFact, ModelCallUsageDelta } from "./auditEventMapping.js";
import type { IReactorServerService, ReactorServerUserInfo } from "./reactorServer.js";
import type {
  ServerV2ActiveNoticeList,
  ServerV2BillingAccount,
  ServerV2BillingEntry,
  ServerV2Client,
} from "./serverV2Client.js";

export const SERVER_V2_CREDENTIAL_KEYS = {
  serverUrl: "reactor:v2:serverUrl",
  tokens: "reactor:v2:tokens",
  user: "reactor:v2:user",
  modelApiKey: "reactor:v2:modelApiKey",
  mcpApiKey: "reactor:v2:mcpApiKey",
  gatewayBaseUrl: "reactor:v2:gatewayBaseUrl",
  machineId: "reactor:v2:machineId",
  /** 本次会话的登录方式：`password`（走 /auth/login）或 `oauth`（浏览器回环）。 */
  loginMethod: "reactor:v2:loginMethod",
  /** 密码登录时的账号名；改密成功后服务端会吊销会话，用它自动重新登录。 */
  passwordUsername: "reactor:v2:passwordUsername",
} as const;

export interface ServerV2SessionReportingIdentity {
  readonly machineId: string;
  readonly clientType: string;
  readonly clientVersion: string;
}

export interface ServerV2SessionUpsertResult {
  readonly state_seq: number;
  readonly acked_turn: number;
  readonly server_time: string;
}

export interface ServerV2SessionTurnsResult {
  readonly acked_turn: number;
  readonly accepted: number;
  readonly duplicates: number;
  readonly snapshots_acked: readonly string[];
}

export interface ServerV2ResourceSession {
  readonly serverUrl: string;
  readonly accessToken: string;
  readonly client: ServerV2Client;
}

export interface ServerV2BillingSnapshot {
  readonly account: ServerV2BillingAccount;
  readonly entries: readonly ServerV2BillingEntry[];
  readonly total: number;
}

export interface IServerV2ReactorServerService extends IReactorServerService {
  /** 底层 V2 client，供 skills/experts/bundles sync 复用；调用前仍需取得会话。 */
  getClient(): Promise<ServerV2Client>;
  /** 当前 host 会话；token 过期时走单飞 refresh。 */
  getServerSession(): Promise<ServerV2ResourceSession | null>;
  /** 会话上报身份：稳定机器 ID + 客户端类型/版本。 */
  getSessionReportingIdentity(): Promise<ServerV2SessionReportingIdentity>;
  /** 上报会话元数据快照。 */
  reportSessionUpsert(
    sessionId: string,
    body: Record<string, unknown>,
  ): Promise<ServerV2SessionUpsertResult>;
  /** 批量上报轮次事实。 */
  reportSessionTurns(
    sessionId: string,
    afterTurn: number,
    body: Record<string, unknown>,
  ): Promise<ServerV2SessionTurnsResult>;
  /** 统一的“取有效会话 + 执行 client 调用”入口，避免 sync 另造鉴权路径。 */
  withSession<T>(operation: (session: ServerV2ResourceSession) => Promise<T>): Promise<T>;
  /** 重读 /api/v1/me 并更新本地用户缓存。 */
  refreshProfile(): Promise<ReactorServerUserInfo>;
  /** 模型调用 401 后由运行时调用：轮换或重建 model:invoke key。 */
  rotateModelApiKey(): Promise<void>;
  /** 协议拆分后，按模型返回承载它的企业 provider id。 */
  getProviderForModel(modelId: string): Promise<string | null>;
  /** V2 connectors 网关的 mcp:invoke 凭据；无托管 MCP 时按需创建。 */
  getManagedMcpConnection(): Promise<{ serverUrl: string; apiKey: string } | null>;
  /** V2 账单事实；旧 UsageOverview 的 token 字段没有等价值，不在这里冒充。 */
  getBillingSnapshot(): Promise<ServerV2BillingSnapshot>;
  /** 打开服务端网页改密页；V2 改密要求浏览器会话 + CSRF，无 Bearer 等价接口。 */
  openChangePasswordPage(): Promise<void>;
  /** 供 P4 outbox 使用的审计出口；按 V2 单批 200 条切片。 */
  postAuditBatch(request: AuditBatchRequest): Promise<AuditBatchResponse>;
  /**
   * 当前生效且当前用户尚未已阅的运营公告。
   *
   * 需要登录态；没配置服务端地址或没登录时返回空列表而不是抛错，让离线/本地模式静默跳过公告。
   */
  listActiveNotices(platform: "desktop" | "web"): Promise<ServerV2ActiveNoticeList>;
  /**
   * 把一条公告标记为已阅。
   *
   * 服务端按 (公告, 用户) 记录，之后的下发不再包含这条；管理端改了正文会视为新版本重新提醒。
   */
  markNoticeRead(noticeId: number): Promise<void>;
  /**
   * 公开的 critical 旁路，不需要登录。
   *
   * 只在 `listActiveNotices` 因登录态不可用而失败时调用：令牌过期、服务端刚重启这类
   * 时刻，用户更需要知道“服务是不是挂了”。
   */
  listCriticalNotices(platform: "desktop" | "web"): Promise<ServerV2ActiveNoticeList>;
}

export interface CreateServerV2ServiceOptions {
  readonly credentials: ICredentialService;
  readonly providerSettings: IProviderSettingsService;
  readonly openExternal: (url: string) => Promise<void> | void;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly clientId?: string;
  readonly scopes?: readonly string[];
  readonly loginTimeoutMs?: number;
  readonly modelApiKeyName?: string;
  /** 会话上报客户端类型（desktop/web）与版本；缺省 desktop / 0.0.0。 */
  readonly sessionClientType?: string;
  readonly sessionClientVersion?: string;
  /** Web worker: keep the legacy Web uid returned by password login instead of V2 UUID. */
  readonly webUidFromPasswordLogin?: boolean;
  /** Web worker: explicit model gateway base URL (desktop keeps catalog URL). */
  readonly gatewayBaseUrl?: string;
  readonly policyFilePath?: string;
  readonly auditOutboxPath?: string;
  /**
   * 启动时补拉策略/补传积压；默认关闭便于单测，生产 node.ts 显式打开。
   */
  readonly bootstrapOnStart?: boolean;
  readonly subscribeUsageDelta?: (listener: (delta: ModelCallUsageDelta) => void) => () => void;
  readonly subscribeAuditFacts?: (listener: (fact: BehaviorAuditFact) => void) => () => void;
  readonly auditFlushDebounceMs?: number;
  readonly auditFlushIntervalMs?: number;
  readonly onLoginSuccess?: () => unknown;
  readonly onLogout?: () => unknown;
  /** 升级后 serverUrl 凭据不可解密时，原子清理坏条目并用安装包预置地址回填；由宿主注入。 */
  readonly recoverUnreadableServerUrl?: () => Promise<string | null>;
}

export class ServerV2ReauthenticationRequiredError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ServerV2ReauthenticationRequiredError";
  }
}

export class ServerV2UnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerV2UnsupportedError";
  }
}

export class ServerV2PasswordChangeRequiredError extends Error {
  constructor(message = "账号必须先完成密码修改，请前往服务端网页修改后重新登录") {
    super(message);
    this.name = "ServerV2PasswordChangeRequiredError";
  }
}
