import { ServiceChannels } from "@zcode/shared";
import type { ReactorDesktopPolicy, ReactorServerApiMode } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";
import type { ReactorMyQuota } from "./reactorServerP4Endpoints.js";

/**
 * 企业服务端（Reactor Server）接入服务。
 *
 * 负责三件事，且**只有它**能写这三处状态（单一所有者）：
 *  1. 企业登录令牌：存 `ICredentialService` 的 `reactor:*` 键（加密落盘），不写窗口 bridge；
 *  2. 企业 provider 条目：经 `IProviderSettingsService` 写 personal overlay，不另起配置文件；
 *  3. 网关请求鉴权材料：内存缓存短期网关令牌，供模型请求**每次现场解析**（见 §设计文档 4.2）。
 *
 * 设计依据：`docs/未完成/未完成-服务端接线-方案-v1.md`。
 */

/** 企业服务端地址（身份进程，形如 `http://10.0.0.5:8791`）。网关默认取同主机 `:8790`。 */
export interface ReactorServerLoginInput {
  readonly serverUrl: string;
  readonly username: string;
  readonly password: string;
}

/** 登录后对外暴露的身份信息（不含任何令牌）。 */
export interface ReactorServerUserInfo {
  readonly uid: string;
  readonly name: string;
  /**
   * 账号名（服务端 users.login_name，登录凭据之一，如 `gaosj`）。
   * 旧服务端/旧版本地缓存没有该字段：需要展示「账号」的地方回落到 name，
   * 绝不能回落到 uid —— 那是 UUID，对用户毫无意义。
   */
  readonly loginName?: string;
  /**
   * 账号邮箱（登录凭据之一，可在设置页自助修改）。
   * 旧服务端/旧版本地缓存没有该字段，空串/undefined 都按「未知」展示。
   */
  readonly email?: string;
  readonly role: string;
  /** 旧服务端给数字部门 id；V2 用分组 UUID 字符串表示，无部门时为 null。 */
  readonly deptId: number | string | null;
  readonly deptPath: string | null;
  /**
   * true = 该账号必须修改初始密码后才能继续使用（首次登录 / 被管理员重置后）。
   * 桌面端据此弹阻断式改密框；旧版本服务端不下发，客户端一律兜底成 false。
   */
  readonly mustChangePassword: boolean;
  /**
   * 是否具备本地密码（LDAP/SSO 账号为 false）。
   * undefined = 老服务端未下发：UI 沿用「前往网页修改」的兼容路径。
   */
  readonly hasPassword?: boolean;
}

/** 服务端下发的知识库模型（向量 / 重排序），仅供展示，不进对话模型选择器。 */
export interface ReactorServerKnowledgeModel {
  readonly id: string;
  readonly displayName: string;
  readonly kind: "embedding" | "rerank";
  /** 向量模型才有：维度，服务端没配时为 undefined。 */
  readonly dimension?: number;
}

export interface ReactorServerStatus {
  /** 是否已配置服务端地址。 */
  readonly configured: boolean;
  /** 是否处于已登录且令牌有效状态。 */
  readonly loggedIn: boolean;
  /**
   * 凭据采集方式。旧服务端缺省为账号密码；Server-V2 按本次会话实际使用的
   * 登录方式返回 `oauth`（浏览器回环）或 `password`（内嵌账号密码）。
   * Renderer 据此决定打开浏览器还是渲染密码表单。
   */
  readonly loginMode?: "oauth" | "password";
  readonly serverUrl: string | null;
  /** 网关基址（无尾斜杠），形如 `http://10.0.0.5:8790/v1`。 */
  readonly gatewayBaseUrl: string | null;
  readonly user: ReactorServerUserInfo | null;
  /** 该服务端下发的可用模型 id（仅 chat 板块），来自网关 `/v1/models`。 */
  readonly models: readonly string[];
  /**
   * 服务端下发的向量 / 重排序模型（知识库板块）。
   * 与 `models` 分开：它们不进对话模型选择器，但用户需要在账户页看到自己被授权了哪些。
   * 旧服务端/未同步过目录时为 undefined。
   */
  readonly knowledgeModels?: readonly ReactorServerKnowledgeModel[];
  /** 登录态失效原因（过期/被吊销/服务端不可达），未失效时为 null。 */
  readonly lastError: string | null;
  /**
   * 当前处于本地应急模式：用固定应急口令进入，未连企业服务端。
   * 此时 `loggedIn` 为 true（放行工作区），但没有企业身份、没有服务端下发的模型，
   * 界面需要明确标示，避免用户误以为仍受企业管控。
   */
  readonly localMode?: boolean;
  /**
   * 本进程**实际生效**的服务端协议。
   *
   * 与 `loginMode` 的分工：`loginMode` 只表达「要不要收集密码」，本字段表达
   * 「现在跑的是哪套实现」。用户切换协议后、应用重启前，marker 已是新值而本进程仍是旧值
   * —— 此时界面必须显示「重启后生效」，不能让用户以为切换已完成。
   */
  readonly apiMode: ReactorServerApiMode;
  /** marker 里记录的用户期望协议；与 `apiMode` 不同 = 切换尚未生效（需重启）。 */
  readonly apiModePending: ReactorServerApiMode;
  /**
   * 本次登录是否**必须重启应用**才生效。
   *
   * 只有「本进程已按某个企业 uid 解析过数据命名空间」且「这次登录的是另一个 uid」时才为 true：
   * 那种情况下记忆与审计的数据根已绑定旧 uid，进程内改不掉（`getZCodeDataScope()` 有进程级缓存）。
   *
   * 任务与会话索引（`~/.reactor/v2/tasks-index.sqlite`）与登录身份无关，不参与该判定；
   * 单人单机、或本进程仍是 local 态时一律 false —— 登录后直接进工作区，不再重启。
   */
  readonly dataScopeSwitchRequired: boolean;
}

/** 模型请求的鉴权材料：只暴露 apiKey，调用方负责放进请求头。 */
export interface ReactorServerRequestAuth {
  readonly apiKey: string;
}

/**
 * 用量上报的本地状态（P4.1）：只读投影，**不含** outbox 写入权。
 *
 * 为什么只给这些：Renderer 需要「有没有积压 / 上次上报失败原因」来展示与排障，
 * 但入队、peek、ack 全部属于 Host 内部语义（P4 文档 §4.2），暴露出去就等于开了第二条写路径。
 */
export interface ReactorServerAuditStatus {
  /** 正在启用上报（已登录且已挂上用量事件源）。 */
  readonly active: boolean;
  /** outbox 当前积压条数。 */
  readonly pendingEvents: number;
  /** 最近一次 flush 成功/失败时间（ISO8601）；从未 flush 过为 null。 */
  readonly lastFlushAt: string | null;
  /** 最近一次 flush 的结果摘要（失败原因）。 */
  readonly lastError: string | null;
}

/** 组织策略的只读视图（设置页展示 + 排障；强制点由 CLI 直接读缓存文件）。 */
export interface ReactorServerPolicyView {
  /** server = 有服务端下发的策略；unknown = 未登录/从未拉到（视为不限制）。 */
  readonly source: "server" | "cache" | "unknown";
  /** 上次刷新失败（仍在用上一份策略）。 */
  readonly stale: boolean;
  readonly fetchedAt: string | null;
  /** null = 无策略 = 不限制。 */
  readonly policy: ReactorDesktopPolicy | null;
  readonly error: string | null;
}

/**
 * 设置页「账号」分区·组织页的用量简报（P4.1 做-4 / R5）。
 *
 * 月度累计取服务端 `GET /desktop/usage/summary`（权威口径，只有企业 provider 的调用在报），
 * 本地只补「待上报条数」这一项 Host 事实；未登录/服务端不可达时 `monthTokens` 为 null，
 * UI 如实显示"暂不可用"，不拿本地缓存冒充月度累计（P4 文档 §7-4）。
 */
/**
 * 账户钱包：额度余额与流水。
 *
 * 为什么单独定义而不直接用 `ServerV2BillingAccount`：设置页是协议无关的 UI，
 * 旧服务端没有账单能力时返回 null，类型不能绑死在某套协议上。
 * 字段语义与服务端 `/api/v1/billing/account` 一致，金额是十进制字符串（避免浮点误差）。
 */
export interface ReactorServerBillingAccount {
  readonly balance: string;
  readonly frozen: string;
  readonly available: string;
  readonly quota: string;
  readonly periodStartAt: string | null;
  readonly periodEndAt: string | null;
}

/** 一条额度流水：`grant` 发放 / `charge` 消耗 / `refund` 退回。 */
export interface ReactorServerBillingEntry {
  readonly id: string;
  readonly entryType: string;
  readonly category: string;
  readonly itemName: string | null;
  readonly creditDelta: string;
  readonly balanceAfter: string;
  readonly occurredAt: string;
}

export interface ReactorServerBillingSnapshot {
  readonly account: ReactorServerBillingAccount;
  readonly entries: readonly ReactorServerBillingEntry[];
  readonly total: number;
}

/** 一条额度申请：用户提交，管理员审批。 */
export interface ReactorServerCreditRequest {
  readonly id: string;
  readonly amount: string;
  readonly reason: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly requestedAt: string;
  readonly reviewedAt: string | null;
  readonly reviewNote: string | null;
}

export interface ReactorServerUsageOverview {
  readonly quotaLimit: number | null;
  readonly alertThresholds: readonly number[];
  readonly policySource: ReactorServerPolicyView["source"];
  readonly policyStale: boolean;
  /** 策略摘要用：命令黑名单 / 出网白名单条数（0 = 该项不限制）。 */
  readonly commandBlacklistCount: number;
  readonly egressAllowlistCount: number;
  /**
   * 产品文档入口地址（策略配置位）：null = 未配置，UI 弹提示而不跳转。
   * 消费方见 docs/已完成/已完成-产品文档入口.md。
   */
  readonly productDocsUrl: string | null;
  /** 本自然月企业网关模型调用累计 token；null = 服务端不可达/未登录。 */
  readonly monthTokens: number | null;
  /** 额度使用率（0-1）；无上限或取不到用量时为 null。 */
  readonly percent: number | null;
  /** 是否已跨过最高告警阈值（只提示，不阻断）。 */
  readonly quotaExceeded: boolean;
  /**
   * 「我的额度」（QTM P4c）：服务端按令牌解析出的适用规则与各自用量，
   * 每项自带 used/limit ⇒ 分子分母同源，任何角色都能正确显示进度。
   * null/undefined = 未登录 / 服务端不可达 / 老服务端无该端点（UI 回落 `quotaLimit` 旧口径）。
   */
  readonly myQuota?: ReactorMyQuota | null;
  readonly pendingEvents: number;
  readonly lastFlushAt: string | null;
  readonly lastError: string | null;
}

export interface IReactorServerService {
  getStatus(): Promise<ReactorServerStatus> /** 登录并完成"取网关令牌 + 拉模型目录 + 写企业 provider"三步。 */;
  /**
   * 只读本地登录身份（serverUrl + user 凭据），不刷新 token、不发网络请求。
   * Web worker 用它校验「网关会话 uid」与「worker 当前登录 uid」一致。
   */
  getSessionIdentity(): Promise<ReactorServerUserInfo | null>;
  /**
   * 从服务端刷新登录用户资料（昵称/邮箱/分组），并写回本地缓存。
   * 旧服务端不实现；设置页在发现本地缓存缺邮箱时补拉一次。
   */
  refreshProfile?(): Promise<ReactorServerUserInfo>;
  /**
   * 账号密码登录（唯一登录方式，2026-12-13 起）。
   *
   * 原先还有一条浏览器授权（OAuth 回环）的 `login()`，产品上已经废弃：
   * 服务端统一走 `/auth/login`，桌面端不需要开浏览器。应急口令
   * （`REACTOR_SERVER_LOCAL_MODE_PASSWORD`）也在这个入口里判定。
   */
  loginWithPassword(input: {
    serverUrl: string;
    username: string;
    password: string;
  }): Promise<ReactorServerStatus>;
  /** 退出：尽力通知服务端吊销 refresh，然后清空本地令牌与企业 provider 的模型清单。 */
  logout(): Promise<void>;
  /**
   * 自助修改密码。成功后会清掉 mustChangePassword 并刷新本地缓存的 user，
   * 使强制改密弹窗自动消失（无需重新登录）。
   */
  changePassword(oldPassword: string, newPassword: string): Promise<ReactorServerStatus>;
  /**
   * 修改当前登录账号的昵称/邮箱（Server-V2 独有）。
   * 成功后返回刷新过的状态；旧服务端没有该方法，UI 按能力探测隐藏入口。
   */
  updateProfile?(input: { name?: string; email?: string }): Promise<ReactorServerStatus>;
  /** 重新拉取模型目录并写回企业 provider。 */
  syncModels(): Promise<readonly string[]>;
  /**
   * 若该 provider 属于企业服务端，返回**现场解析**的鉴权材料；否则返回 null
   * （调用方继续走原有链路 —— 绝不能在这里静默降级成直连上游）。
   */
  resolveGatewayAuth(providerId: string, modelId: string): Promise<ReactorServerRequestAuth | null>;
  /** 运行时收到模型 401 后轮换/重建网关 Key；旧服务端不实现。 */
  rotateGatewayAuth?(): Promise<void>;
  /**
   * 该 provider 是否为企业服务端托管的哨兵条目（`isReactorServerManagedApiKey` 判定，
   * 以 Host 的 provider 配置与 `reactor:providerId` 为唯一事实）。供用量上报过滤使用。
   */
  isEnterpriseProvider(providerId: string): Promise<boolean>;
  /** 立即上报一次积压用量（登录成功/退出前由服务内部触发；此处供探针与"手动补传"）。 */
  flushUsageReports(): Promise<ReactorServerAuditStatus>;
  /** 只读：本地积压与最近一次上报结果。 */
  getUsageReportStatus(): Promise<ReactorServerAuditStatus>;
  /** 立即刷新组织策略（拉取失败保留上一份）；返回刷新后的视图。 */
  refreshPolicy(): Promise<ReactorServerPolicyView>;
  /** 只读：当前生效的组织策略视图（不发起网络）。 */
  getPolicy(): Promise<ReactorServerPolicyView>;
  /**
   * 同步读取当前生效策略；执行期同步门控（电脑控制）使用，不发起网络。
   * 未读盘/无策略 = null，调用方按 fail-closed 处理。
   */
  getPolicySnapshot?(): ReactorDesktopPolicy | null;
  /** 设置页用量简报（服务端月度累计 + 策略额度 + 本地积压）。 */
  getUsageOverview(): Promise<ReactorServerUsageOverview>;
  /**
   * 账户钱包快照：额度余额 + 最近的额度流水。
   *
   * `null` = 该服务端协议没有账单能力（旧 JWT 服务端），UI 据此不渲染钱包分区，
   * 而不是把「没有数据」显示成「余额 0」。
   */
  getWalletSnapshot?(): Promise<ReactorServerBillingSnapshot | null>;
  /**
   * 我的额度申请记录；旧服务端/未登录返回不足时调用方隐藏入口。
   */
  listCreditRequests?(): Promise<readonly ReactorServerCreditRequest[]>;
  /** 提交额度申请；金额是十进制积分字符串，整数字符串由服务端校验。 */
  submitCreditRequest?(input: {
    amount: string;
    reason: string;
  }): Promise<ReactorServerCreditRequest>;
  /**
   * 托管 MCP relay 短期令牌与其基地址（治理平面 P0，spec 见 docs/未完成/未完成-MCP治理平面-spec-v1.md）。
   * 未登录 / 老服务端 / 拉取失败 → null（调用方不注入托管条目；凭据永不出服务端）。
   */
  getManagedMcpRelayAuth(): Promise<{
    token: string;
    serverUrl: string;
  } | null>;
  /**
   * 当前生效的服务端协议（`legacy` / `v2`）。
   *
   * 返回的是**本进程实际创建的实现**，不是 marker 里的期望值：用户切换后、应用重启前
   * 两者会短暂不一致，此时界面以本进程为准并提示「重启后生效」。
   */
  getApiMode(): Promise<ReactorServerApiMode>;
  /**
   * 写入协议偏好（`{数据根}/server-api.json`）。
   *
   * **不立即生效**：两套实现的服务对象不同（旧链路持 JWT + 网关令牌，V2 持 OAuth token
   * + API Key），中途互换会让已登录会话半新半旧。写入方负责提示「重启后生效」；
   * 登录流程会借数据命名空间切换的那次重启完成切换。
   */
  setApiMode(mode: ReactorServerApiMode): Promise<void>;
}

export const IReactorServerService = createServiceDescriptor<IReactorServerService>(
  ServiceChannels.ReactorServer,
);

/** 企业 provider 的展示名（用户可在设置里看到）。 */
export const REACTOR_SERVER_PROVIDER_NAME = "睿核智伴服务端";

/**
 * `access.apiKey` 的占位值：真实密钥**从不落盘**，每次模型请求由
 * `resolveGatewayAuth` 现场注入。写占位而不是空串，是为了通过"必填非空"类校验，
 * 同时让看到配置文件的人一眼知道这不是要手填的字段。
 *
 * 该常量定义在 `@zcode/shared`（CLI 侧 `runner.ts` 也用它判断"是否走运行时鉴权"），
 * 这里重新导出，保证服务端与 CLI 用的是同一个字符串。
 */
export { REACTOR_SERVER_API_KEY_SENTINEL as REACTOR_SERVER_API_KEY_PLACEHOLDER } from "@zcode/shared";

/**
 * 本地应急模式口令。
 *
 * 产品要求「必须先登录」，但服务端断线时不能把用户彻底锁死在登录页。
 * 这个口令**填在「服务端地址」输入框里**（不是单独的密码框）：外形是个地址，
 * 旁人看不出这是后门，只有知道的人才会用。命中后跳过真实登录，进本地工作区。
 *
 * 注意：这是**可用性兜底**，不是安全边界——它只放行本机已有配置，
 * 不提供任何企业身份或服务端资源，泄露它不等于泄露企业数据。
 */
// 修复（2026-12-06）：口令支持环境变量覆盖；未设置时使用约定的应急口令。
// renderer 也会加载本模块，process 不存在时必须走默认值，否则整页 `process is not defined`。
export const REACTOR_SERVER_LOCAL_MODE_PASSWORD = (
  typeof process !== "undefined"
    ? (process.env.ZCODE_REACTOR_LOCAL_MODE_PASSWORD ?? "Password01!")
    : "Password01!"
).trim();

/** 凭据键（`ICredentialService`）。命名空间隔离，避免与官方账号的键互相覆盖。 */
export const REACTOR_SERVER_CREDENTIAL_KEYS = {
  serverUrl: "reactor:serverUrl",
  accessToken: "reactor:accessToken",
  refreshToken: "reactor:refreshToken",
  user: "reactor:user",
  providerId: "reactor:providerId",
  /**
   * 本地应急模式标记（值为启用时间戳）。
   *
   * 服务端断线或企业账号无法登录时，用固定应急口令进入本地模式：不连企业服务端、
   * 不写企业 provider，直接用本机已有配置继续工作。标记落盘是为了重启后仍然生效，
   * 否则每次启动都会被登录门禁拦回登录页。
   */
  localMode: "reactor:localMode",
} as const;
