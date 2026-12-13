/**
 * MCP 连接注册表：按 server name 管理运行时连接实例。
 *
 * 逆向自 PKPM Agent 的 mcp_link/registry。约定：
 *   - 连接状态是唯一真相，本模块持有；配置持久化归 mcp-sync，不在此处。
 *   - 同一 server name 只允许一个活动实例，重复 connect 幂等。
 *   - 实例不落盘，进程重启后重建。
 */

import type { BaseMCPLink } from "./base.js";
import type { ConnectResult, DiscoveryOverrides } from "./types.js";
import { resolveApiCatalogPath } from "./api-catalog.js";
import {
  isEngineeringCatalogRequired,
  isEngineeringCatalogStale,
  readEngineeringConnectorCatalogSync,
  type EngineeringConnectorSpec,
} from "../engineeringConnectorSync.js";
import { BimBaseLink } from "./links/bimbase.js";
import { ComSoftwareLink } from "./links/com-software.js";

type LinkFactory = () => BaseMCPLink;

/**
 * 端口解析器：由宿主注入，把「进程」映射到「MCP 服务端口」。
 *
 * 为什么做成可插拔而不是写死读某个文件：各厂商、各版本的端口落盘位置与
 * 格式都不同，且无法在没有实机的情况下确定。宿主用实际环境里验证过的
 * 方式（配置文件、日志、命名管道、netstat）实现它即可。
 */
export type EngineeringPortResolver = (serverName: string, pid?: number) => number | undefined;

let portResolver: EngineeringPortResolver | undefined;

/**
 * 注入端口解析器；传 undefined 清除。
 *
 * 注入后只影响之后创建的连接实例，已存在的实例保持原样——避免中途换解析器
 * 导致同一连接出现两个端口来源。
 */
export function setEngineeringPortResolver(resolver: EngineeringPortResolver | undefined): void {
  portResolver = resolver;
}

/** 当前是否已注入端口解析器。 */
export function hasEngineeringPortResolver(): boolean {
  return portResolver !== undefined;
}

/** 把全局解析器绑定到具体连接实例。 */
function bindPortResolver<T extends BaseMCPLink>(link: T, serverName: string): T {
  if (portResolver && link instanceof BimBaseLink) {
    link.setPortResolver((pid?: number) => portResolver?.(serverName, pid));
  }
  return link;
}

/**
 * 桌面软件的连接配置；工厂与诊断共用，避免两处漂移。
 *
 * 「桌面软件」而不是「COM 软件」，是因为这些产品虽然都被技能正文当作本地
 * 建模能力调用，但 Python 侧的桥接方式并不相同：COM、.NET 程序集、本地 HTTP、
 * Ruby 插件、自带 Python 解释器都有。共同点是：
 *   1. Node 侧不建立 MCP 会话，连接 = 进程/安装发现 + 本地 API 目录注入；
 *   2. 真正的调用由 Python 执行器里的技能脚本完成。
 */
export interface DesktopServerSpec {
  productName: string;
  exeName: string;
  catalogId: string;
  /** COM ProgID：只有 COM 系软件有。注册表已注册时可跳过 exe 定位。 */
  progId?: string;
  /** 校验安装根的特征相对路径；为空表示只按 exe 名与目录存在性判断。 */
  featurePaths?: string[];
  /** 环境变量名：可直接指向 exe 或安装根。 */
  exeEnvVars?: string[];
  rootEnvVars?: string[];
  /**
   * 桥接方式。`mcp` 表示建模内核（BIMBase/PKPM）走 MCP 握手，其余走
   * 进程发现 + 本地 API 目录。
   */
  bridge: "com" | "dotnet" | "http" | "ruby" | "python" | "mcp";
  /**
   * 对应技能目录名（如 `PKPM-Link`）。建模内核没有本地 API 目录，
   * 能力总览与「一键用它」只能靠这个字段定位技能包。
   */
  skillDir?: string;
  /** 多条示例问法；详情弹层逐条列出，点一下预填到新会话草稿。 */
  starters?: string[];
  /** 已知限制或使用前提，展示给用户看。 */
  note?: string;
  /** 一句示例用法，用于「能力总览」告诉用户能怎么开口。 */
  hint?: string;
}

/**
 * 内置的建模内核（BIMBase / PKPM），仅在拿不到服务端目录时作为兜底。
 *
 * 服务端成为唯一权威后，这两个与其余桌面软件走同一条通道（connectors 表
 * + /api/v1/engineering/connectors）。这里保留一份是为了「从未登录 / 断网」
 * 的机器仍有工程能力，与内置桌面软件清单同一取舍。
 */
export const MODELING_CORE_SPECS: Array<{ serverName: string } & DesktopServerSpec> = [
  {
    serverName: "bimbase",
    productName: "BIMBase / PlantS",
    exeName: "BIMBase.exe",
    catalogId: "",
    featurePaths: ["PlantSPythonEnv"],
    exeEnvVars: ["BIMBASE_EXE_PATH", "PLANTS_EXE_PATH"],
    rootEnvVars: ["BIMBASE_HOME", "BIMBASE_ROOT", "PLANTS_HOME", "PLANTS_ROOT"],
    bridge: "mcp",
    skillDir: "PlantS-Link",
    hint: "用 PlantS 建一段管道并导出模型。",
  },
  {
    serverName: "pkpmmcp",
    productName: "PKPM（建模内核）",
    exeName: "BIMBase.exe",
    catalogId: "",
    featurePaths: ["PlantSPythonEnv"],
    exeEnvVars: ["BIMBASE_EXE_PATH", "PLANTS_EXE_PATH"],
    rootEnvVars: ["BIMBASE_HOME", "BIMBASE_ROOT", "PLANTS_HOME", "PLANTS_ROOT"],
    bridge: "mcp",
    skillDir: "PKPM-Link",
    hint: "建一层框架并计算配筋。",
  },
];

/**
 * 已登记的 COM 系软件。
 *
 * ProgID 用于注册表判断「是否已安装」：autocad 经本机 2021 实测；
 * sap2000 / etabs / rhino 取自厂商公开文档，本机未安装，未验证。
 */
export const COM_SERVER_SPECS: Record<string, DesktopServerSpec> = {
  sap2000: {
    productName: "SAP2000",
    exeName: "SAP2000.exe",
    progId: "CSI.SAP2000.API.SapObject",
    catalogId: "sap2000",
    bridge: "com",
    hint: "建一个三层框架并跑模态分析。",
  },
  etabs: {
    productName: "ETABS",
    exeName: "ETABS.exe",
    progId: "CSI.ETABS.API.ETABSObject",
    catalogId: "etabs",
    bridge: "com",
    hint: "按规范定义荷载工况并输出楼层剪力。",
  },
  autocad: {
    productName: "AutoCAD",
    exeName: "acad.exe",
    progId: "AutoCAD.Application",
    catalogId: "autocad",
    bridge: "com",
    hint: "把图纸里墙体所在的图层统一改名。",
  },
  rhino: {
    productName: "Rhino",
    exeName: "Rhino.exe",
    progId: "Rhino.Application",
    catalogId: "rhino",
    bridge: "com",
    hint: "用 RhinoScript 生成一版参数化曲面。",
  },
};

/**
 * 已登记的非 COM 桌面软件。
 *
 * 这五个产品没有可用的本机 ProgID 证据（要么根本不是 COM 服务器），因此
 * 安装发现只能靠 exe 名 + 环境变量；连接时若自动发现失败，请显式传 exePath。
 * exe 名取自厂商安装器与技能正文，本机未安装、未实机验证；版本升级可能改名，
 * 环境变量优先于猜测的文件名。
 */
export const LOCAL_API_SERVER_SPECS: Record<string, DesktopServerSpec> = {
  tekla: {
    productName: "Tekla Structures",
    exeName: "TeklaStructures.exe",
    catalogId: "tekla",
    exeEnvVars: ["TEKLA_EXE_PATH"],
    rootEnvVars: ["TEKLA_HOME", "TEKLA_ROOT"],
    bridge: "dotnet",
    note: "只复用已运行且已打开模型的实例，不自动启动；API 为 .NET 程序集（Tekla.Structures），经 Python CLR 调用。",
    hint: "创建一个 H400×200 的梁柱节点。",
  },
  midas: {
    productName: "MIDAS Civil/Gen NX",
    exeName: "MidasCivil.exe",
    catalogId: "midas",
    exeEnvVars: ["MIDAS_EXE_PATH"],
    rootEnvVars: ["MIDAS_HOME", "MIDAS_ROOT"],
    bridge: "http",
    note: "MIDAS 走本地 HTTP API：在软件内「工具 → API → API Settings」配置 Base URL 与 MAPI-Key，连接由 Python 侧完成，不需要端口反查。",
    hint: "查一下当前模型的单位设置。",
  },
  sketchup: {
    productName: "SketchUp",
    exeName: "SketchUp.exe",
    catalogId: "sketchup",
    exeEnvVars: ["SKETCHUP_EXE_PATH"],
    rootEnvVars: ["SKETCHUP_HOME", "SKETCHUP_ROOT"],
    bridge: "ruby",
    note: "经 SketchUp 内插件桥调用 Ruby API；首次连接会自动安装插件，已开着的 SketchUp 需重启一次才连得上。",
    hint: "按尺寸批量生成一组家具组件。",
  },
  staadpro: {
    productName: "STAAD.Pro",
    exeName: "STAADPro.exe",
    catalogId: "staadpro",
    exeEnvVars: ["STAADPRO_EXE_PATH"],
    rootEnvVars: ["STAADPRO_HOME", "STAADPRO_ROOT"],
    bridge: "com",
    note: "经 OpenSTAAD COM（openstaadpy）调用；只挂接已运行并打开模型的实例，不自动启动、不代开文件。",
    hint: "建一个钢框架并做承载力验算。",
  },
  abaqus: {
    productName: "Abaqus",
    exeName: "abaqus.exe",
    catalogId: "abaqus",
    exeEnvVars: ["ABAQUS_EXE_PATH"],
    rootEnvVars: ["ABAQUS_HOME", "ABAQUS_ROOT"],
    bridge: "python",
    note: "通过 Abaqus 自带 Python 连接；启动器随版本改名（如 abq2024.exe），建议用 exePath 或 ABAQUS_EXE_PATH 指定。",
    hint: "提交一个静力分析作业并提取最大应力。",
  },
};

/** 兼容旧名：COM 系配置只是桌面软件配置的一种，字段完全一致。 */
export type ComServerSpec = DesktopServerSpec;

/** 列出全部 COM 系配置（含 serverName），供诊断遍历。 */
export function listComServerSpecs(): Array<{ serverName: string } & DesktopServerSpec> {
  return Object.entries(COM_SERVER_SPECS).map(([serverName, spec]) => ({ serverName, ...spec }));
}

/** 内置的桌面软件配置（COM + 本地 API 两类 + 建模内核），未经服务端覆盖。 */
function listBuiltinDesktopSpecs(): Array<{ serverName: string } & DesktopServerSpec> {
  return [
    ...MODELING_CORE_SPECS,
    ...listComServerSpecs(),
    ...Object.entries(LOCAL_API_SERVER_SPECS).map(([serverName, spec]) => ({
      serverName,
      ...spec,
    })),
  ];
}

/**
 * 解析最终连接器目录：服务端目录存在时**严格替换**内置清单，否则回退内置。
 *
 * 2026-12-04 改为服务端权威。此前是「内置打底 + 服务端按 server name 叠加」，
 * 服务端不下发的条目仍保留内置默认，导致管理台下架某个连接器后桌面端依旧显示、
 * 依旧能连——产品要的是真正的管控。契约见
 * docs/specs/engineering-connector-server-authoritative.md。
 *
 * 为什么保留「缓存不存在才用内置」这一档：缓存缺失 = 这台机器从未与服务端建立过
 * 目录（未登录 / 本地应急模式 / 缓存损坏），此时没有任何服务端意见可遵循，按出厂
 * 能力可用。缓存一旦存在（含空数组），服务端就是唯一真相——空数组表示「一个都不给」。
 *
 * 断线与下架因此可区分：同步失败保留上一份缓存（见 engineeringConnectorSync.ts），
 * 下架则在下一次成功同步后生效。
 */
function resolveSpecs(
  builtin: Array<{ serverName: string } & DesktopServerSpec>,
  downloaded: readonly EngineeringConnectorSpec[] | null,
): Array<{ serverName: string } & DesktopServerSpec> {
  if (!downloaded) {
    // 已登录企业服务端却没有目录文件：没有任何服务端授权可遵循，一条都不登记。
    // 这是「管理台整体停用 + 本机从未同步成功」时必须走的路径，不能再拿内置清单兜底。
    if (isEngineeringCatalogRequired()) return [];
    return builtin;
  }
  return downloaded.map((entry) => ({
    serverName: entry.server,
    productName: entry.productName || entry.server,
    exeName: entry.exeName,
    // catalogId 是 API 目录的定位键，缺失会让 function_search 查不到任何函数。
    // 服务端权威后不再有内置值可沿用，原样透传，由服务端保证完整。
    catalogId: entry.catalogId ?? "",
    ...(entry.progId ? { progId: entry.progId } : {}),
    ...(entry.featurePaths?.length ? { featurePaths: entry.featurePaths } : {}),
    ...(entry.exeEnvVars?.length ? { exeEnvVars: entry.exeEnvVars } : {}),
    ...(entry.rootEnvVars?.length ? { rootEnvVars: entry.rootEnvVars } : {}),
    // bridge 决定连接提示与诊断文案，必须如实反映服务端配置。
    bridge: (entry.bridge as DesktopServerSpec["bridge"]) ?? "com",
    ...(entry.skillDir ? { skillDir: entry.skillDir } : {}),
    ...(entry.starters?.length ? { starters: entry.starters } : {}),
    ...(entry.note ? { note: entry.note } : {}),
    ...(entry.hint ? { hint: entry.hint } : {}),
  }));
}

/**
 * 列出全部桌面软件配置（COM + 本地 API 两类），供诊断与工厂共用。
 *
 * 三个消费方（诊断、能力总览、MCP 工厂）都走这里，保证「设置页看到的」
 * 「市场页看到的」「Agent 能连的」是同一份清单——因此这里收紧后，
 * 下架的连接器在 MCP 侧也会直接变成「不支持的服务」，无法绕过 UI 连接。
 */
export function listDesktopServerSpecs(): Array<{ serverName: string } & DesktopServerSpec> {
  return resolveDesktopConnectorCatalog().specs;
}

/** 目录解析结果：除清单本身，还带上「这份清单是谁给的」，供诊断与界面显示来源。 */
export interface DesktopConnectorCatalog {
  specs: Array<{ serverName: string } & DesktopServerSpec>;
  /**
   * server：目录来自服务端落盘文件，服务端是唯一真相（可能为空数组）；
   * builtin：本地从未同步成功，按出厂清单放行（未登录 / 本地独立模式）。
   */
  source: "server" | "builtin";
  /** 服务端目录 revision；builtin 时缺省。 */
  revision?: string;
  /** 最近一次成功同步时间（ISO）；builtin 时缺省。 */
  fetchedAt?: string;
}

/**
 * 解析目录并标注来源。
 *
 * 存在的意义：管理台停用连接器后界面却照旧显示全部，仅凭界面无法区分
 * 「服务端确实这么下发」和「本地根本没读到服务端目录，回退到出厂清单」。
 * 把 source/fetchedAt 一并交给诊断报告，界面就能把这件事说清楚。
 */
export function resolveDesktopConnectorCatalog(): DesktopConnectorCatalog {
  const downloaded = readEngineeringConnectorCatalogSync();
  return {
    specs: resolveSpecs(listBuiltinDesktopSpecs(), downloaded?.connectors ?? null),
    source: downloaded ? "server" : "builtin",
    ...(downloaded?.revision ? { revision: downloaded.revision } : {}),
    ...(downloaded?.fetchedAt ? { fetchedAt: downloaded.fetchedAt } : {}),
  };
}

/** 桥接方式的中文名，用于连接提示与错误文案。 */
const BRIDGE_LABELS: Record<DesktopServerSpec["bridge"], string> = {
  com: "COM",
  dotnet: ".NET",
  http: "本地 HTTP API",
  ruby: "Ruby 插件",
  python: "自带 Python",
  mcp: "MCP",
};

/**
 * 已登记可连接的产品，全部由 `listDesktopServerSpecs()` 派生。
 *
 * 两类：建模内核（bridge=mcp）走 MCP 握手；其余走进程发现 + 本地 API 目录。
 * 服务端目录里没有的 server 不登记，因此管理台下架后 `connect_to_server`
 * 会直接返回「不支持的服务」，Agent 无法绕过 UI 连接。
 *
 * 惰性构建而非模块加载时展开：服务端下发的目录文件由 services 层在登录后异步同步，
 * MCP 子进程启动可能早于它落盘。首次真正需要连接时才读文件，能拿到较新的目录。
 */
let factories: Record<string, LinkFactory> | undefined;
/**
 * 构建 `factories` 时依据的目录 revision。
 *
 * MCP 子进程是独立进程，宿主的 `invalidateEngineeringFactories()` 传不过来，
 * 长会话里它会一直用启动时那份工厂表——管理台下架一个连接器，模型仍然能连。
 * 所以这里每次取表都读一次目录 revision（4KB 文件，连接/枚举调用频率很低），
 * 变了就重建。宿主侧的内存失效仍然保留，用于写完文件后的即时生效。
 */
let factoriesRevision: string | null = null;

function linkFactories(): Record<string, LinkFactory> {
  const currentRevision = readEngineeringConnectorCatalogSync()?.revision ?? null;
  if (factories && factoriesRevision === currentRevision) return factories;
  factoriesRevision = currentRevision;
  factories = Object.fromEntries(
    listDesktopServerSpecs().map((spec) => [
      spec.serverName,
      // 建模内核与桌面软件的连接方式不同：前者直接对 MCP 服务握手（工具清单由
      // tools/list 提供），后者只做进程发现 + 注入本地 API 目录。
      // 用 bridge 分派而不是按名字硬编码，服务端新增同类内核时无需再改这里。
      spec.bridge === "mcp"
        ? () => bindPortResolver(new BimBaseLink({ serverName: spec.serverName }), spec.serverName)
        : () =>
            new ComSoftwareLink({
              serverName: spec.serverName,
              productName: spec.productName,
              exeName: spec.exeName,
              featurePaths: spec.featurePaths ?? [],
              exeEnvVars: spec.exeEnvVars,
              rootEnvVars: spec.rootEnvVars,
              windowsOnly: true,
              progId: spec.progId,
              bridgeLabel: BRIDGE_LABELS[spec.bridge],
              note: spec.note,
              // 目录路径必须在这里解析出来：只传 id 会让 loadApiCatalogTools 因 path 缺失
              // 直接返回空数组，桌面软件的 function_search 永远查不到函数。
              catalog: { id: spec.catalogId, path: resolveApiCatalogPath(spec.catalogId) },
            }),
    ]),
  );
  return factories;
}

/**
 * 丢弃已构建的工厂表，让下次连接重新读取服务端目录。
 *
 * 同步器写完文件后调用它：否则已运行的长会话会一直用启动时那份清单。
 * 已建立的连接实例不受影响（`activeLinks` 独立持有），只有新连接走新表。
 */
export function invalidateEngineeringFactories(): void {
  factories = undefined;
  factoriesRevision = null;
}

/**
 * 目录更新后回收「已经不在清单里」的连接。
 *
 * 为什么不能只重建工厂表：长会话里那个连接仍然活着，模型还能继续调它的工具，
 * 用户看到的也是「已连接」。管理台下架一个连接器，端侧必须在同一轮里把它断掉，
 * 否则「停用」只作用于下一次连接，等于没停。
 *
 * 返回被断开的 server name，供上层记日志或提示。
 */
export function reconcileEngineeringConnections(): string[] {
  const allowed = new Set(listDesktopServerSpecs().map((spec) => spec.serverName));
  const dropped: string[] = [];
  for (const serverName of [...activeLinks.keys()]) {
    if (allowed.has(serverName)) continue;
    if (disconnectServer(serverName)) dropped.push(serverName);
  }
  return dropped;
}

const activeLinks = new Map<string, BaseMCPLink>();

/** 已支持连接的 server name 列表。 */
export function listSupportedServers(): string[] {
  return Object.keys(linkFactories());
}

/**
 * 是否启用「目录过期就不许新建连接」的守卫。
 *
 * 默认关闭：注册表同时被独立 CLI、单元测试和 MCP 子进程使用，那些宿主没有
 * 能力自己刷新目录，按过期拒绝会把本地单机用法一起堵死。只有装配了同步器的
 * 宿主（desktop main）才把它打开——那里确保目录每分钟被对齐一次。
 */
let freshnessEnforced = false;

/** 由装配了目录同步器的宿主开启；传 false 关闭（登出、测试）。 */
export function setEngineeringCatalogFreshnessEnforced(enforced: boolean): void {
  freshnessEnforced = enforced;
}

/** 当前宿主是否在按「服务端权威」收紧目录（桌面端登录后为 true）。 */
export function isEngineeringCatalogFreshnessEnforced(): boolean {
  return freshnessEnforced;
}

/** 连接指定 server；已连接时幂等返回成功。 */
export async function connectToServer(
  serverName: string,
  options: DiscoveryOverrides = {},
): Promise<ConnectResult> {
  const factory = linkFactories()[serverName];
  if (!factory) {
    return `不支持的服务：${serverName}。可用：${listSupportedServers().join("、")}`;
  }

  // 工厂存在之后再判新鲜度：名字本身不在清单里，刷新也救不回来，那句
  // 「不支持的服务」比「目录过期」更准确。
  // 目录过期意味着「服务端可能已经停用或收回授权」，这时候按本地旧清单放行
  // 就等于绕过管理台的管控。已连着的实例不在这里拦（由目录更新时的回收负责）。
  if (freshnessEnforced && !activeLinks.get(serverName)?.isConnected()) {
    // 已登录却连目录文件都没有：从未同步成功过，出厂清单没有服务端授权，
    // 不能按「本地独立模式」放行——这正是管理台停用后仍能连上的漏洞。
    if (readEngineeringConnectorCatalogSync() === null) {
      return "尚未获取到服务端连接器目录，无法确认授权。请确认客户端已登录且能访问服务端，稍后重试。"
    }
    if (isEngineeringCatalogStale()) {
      return "连接器目录已超过 5 分钟未与服务端同步，暂时无法确认授权。请确认客户端已登录且网络可用，稍后重试。"
    }
  }

  const existing = activeLinks.get(serverName);
  if (existing?.isConnected()) return true;

  const link = existing ?? factory();
  activeLinks.set(serverName, link);

  const result = await link.connect(options);
  if (result !== true) {
    activeLinks.delete(serverName);
  }
  return result;
}

/** 断开指定 server。未连接时静默返回。 */
export function disconnectServer(serverName: string): boolean {
  const link = activeLinks.get(serverName);
  if (!link) return false;
  link.disconnect();
  activeLinks.delete(serverName);
  return true;
}

/** 判断指定 server 当前是否已连接。 */
export function isServerConnected(serverName: string): boolean {
  return activeLinks.get(serverName)?.isConnected() ?? false;
}

/** 取活动连接实例；未连接返回 undefined。 */
export function getActiveLink(serverName: string): BaseMCPLink | undefined {
  const link = activeLinks.get(serverName);
  if (!link) return undefined;
  // 目录里已经没有这个 server（管理台停用/下架）：当场断开，不让工具层继续
  // 通过旧连接执行。子进程是独立进程，宿主侧的「目录更新即断开」传不过来，
  // 这里按目录现状兜底——查询函数、取简报、执行脚本都会经过这里。
  if (!linkFactories()[serverName]) {
    disconnectServer(serverName);
    return undefined;
  }
  return link;
}

/** 取全部活动连接，供提示注入与状态展示。 */
export function getActiveLinks(): Record<string, BaseMCPLink> {
  return Object.fromEntries(activeLinks);
}

/** 取全部已连接的 server name。 */
export function getConnectedServers(): string[] {
  return [...activeLinks.entries()].filter(([, link]) => link.isConnected()).map(([name]) => name);
}

/** 进程退出或切换工程时清空全部连接。 */
export function disconnectAll(): void {
  for (const [name] of activeLinks) disconnectServer(name);
}
