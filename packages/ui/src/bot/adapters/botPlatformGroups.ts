/**
 * [本地定制] 桌面接入端点 + 空端点真实语义（spec 第 9 节）。
 *
 * 为什么单独一个文件：桌面端点要区分「有真实底层」与「只有可读降级」两类，
 * 空端点则把上游的跨 Bot 交换 / gen-ui 应答映射成 Reactor 的本地存储近似实现。
 * 拆出来既守住 botStore.ts 的单文件行数上限，也让平台判断集中在一处。
 *
 * 平台判断的唯一来源是注入的 `isDesktop`（Web 不传）；不能据「方法是否存在」
 * 判断平台——Web 平台桩也实现了 executeDesktopCommand（no-op）。
 */

/* ---------------- 端口：只声明本适配器真正调用的方法 ---------------- */

/** IPlatformService 的子集（更新 / 截图 / CUA / 浏览器）。 */
export interface PlatformPort {
  executeDesktopCommand?(command: string): Promise<unknown>;
  getUpdateState?(): Promise<{
    kind?: string;
    enabled?: boolean;
    version?: string;
  } | null>;
  downloadUpdate?(): Promise<unknown>;
  cancelUpdateDownload?(): Promise<unknown>;
  quitAndInstallUpdate?(): Promise<unknown>;
  captureWindowScreenshot?(): Promise<{
    dataBase64?: string;
    filename?: string;
    contentType?: string;
  } | null>;
  openCuaPermissionOnboarding?(options?: unknown): Promise<unknown>;
  captureBrowserGuestPage?(): Promise<unknown>;
  clearEmbeddedBrowserData?(mode: "cache" | "all"): Promise<unknown>;
}

/** IProviderSettingsService 的子集。 */
export interface ProviderSettingsPort {
  getView(input?: { includeHidden?: boolean }): Promise<{
    providers: Array<{
      providerId: string;
      providerName?: string;
      effectiveConfig?: { access?: unknown };
      personalConfig?: unknown;
      models?: Array<{ modelId?: string; label?: string }>;
    }>;
  }>;
  savePersonalProviderOverlay(
    providerId: string,
    config: unknown,
    metadata?: unknown,
  ): Promise<unknown>;
  createPersonalProvider(input?: unknown): Promise<unknown>;
  deletePersonalProvider(providerId: string): Promise<unknown>;
}

/** IBotsService 的子集（IM 机器人）。 */
export interface BotsPort {
  getStatus?(): Promise<unknown>;
  listBots?(): Promise<
    Array<{ id: string; name: string; provider?: string; enabled?: boolean }>
  >;
  saveBot?(params: unknown): Promise<unknown>;
  deleteBot?(id: string): Promise<unknown>;
  testBot?(id: string): Promise<{ ok?: boolean; message?: string }>;
  createBindCode?(params: unknown): Promise<{ code?: string; expiresAt?: unknown }>;
  beginFeishuRegistration?(input?: unknown): Promise<unknown>;
  pollFeishuRegistration?(input?: unknown): Promise<unknown>;
  beginWeixinRegistration?(): Promise<unknown>;
  pollWeixinRegistration?(input?: unknown): Promise<unknown>;
}

/** ICuaPermissionService 的子集。 */
export interface CuaPermissionPort {
  getStatus(
    workspacePath: string,
    workspaceIdentity?: string,
    options?: { probeScreenCapture?: boolean },
  ): Promise<unknown>;
  restartHelper?(
    workspacePath?: string,
    workspaceIdentity?: string,
    options?: unknown,
  ): Promise<unknown>;
}

export interface PlatformGroupsDeps {
  isDesktop: boolean;
  workspacePath: string;
  workspaceIdentity?: string;
  platform: PlatformPort | null;
  providerSettingsService?: ProviderSettingsPort | null;
  botsService?: BotsPort | null;
  cuaPermissionService?: CuaPermissionPort | null;
  stopGeneration(input: { taskId: string }): Promise<void>;
}

/** 可读降级：code 用 bot/refused，上游会把它当提示展示而不是崩溃。 */
const refuse = (message: string): never => {
  throw Object.assign(new Error(message), { code: "bot/refused" });
};

/* ---------------- 本地存档（空端点的近似实现） ---------------- */

const EXCHANGE_KEY = "reactor-bot-exchange-v1";
const VIEW_REPLY_KEY = "reactor-bot-view-replies-v1";
const LEARNING_KEY = "reactor-bot-learning-answers-v1";
const BTW_DISMISSED_KEY = "reactor-bot-btw-dismissed-v1";

export interface ExchangeRow {
  id: string;
  from: string;
  to: string;
  text: string;
  role: "request" | "reply" | "room";
  time: number;
}

function readLocal<T>(key: string, fallback: T): T {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocal(key: string, value: unknown): void {
  try {
    localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // 配额满 / 隐私模式：本地存档失败不影响主流程。
  }
}

/* ---------------- 更新状态映射 ---------------- */

function mapUpdateState(state: {
  kind?: string;
  enabled?: boolean;
  version?: string;
} | null): Record<string, unknown> {
  const enabled = state?.enabled ?? true;
  const checkedAt = Date.now();
  const source = "registry";
  switch (state?.kind) {
    case "checking":
      return { phase: "checking", enabled, checkedAt, source };
    case "update-available":
      return {
        phase: "idle",
        available: true,
        latest: state.version,
        enabled,
        checkedAt,
        source,
      };
    case "download-progress":
      return {
        phase: "installing",
        available: true,
        latest: state.version,
        enabled,
        checkedAt,
        source,
      };
    case "update-downloaded":
      return {
        phase: "installed",
        available: true,
        latest: state.version,
        enabled,
        checkedAt,
        source,
      };
    default:
      return { phase: "idle", enabled, checkedAt, source };
  }
}

/* ---------------- 适配器 ---------------- */

export function createPlatformGroups(deps: PlatformGroupsDeps) {
  const desktop = () => deps.isDesktop === true;

  return {
    /* ---------- 宿主更新 ---------- */

    async updateCheck(payload: { fresh?: boolean } | null) {
      const platform = deps.platform;
      if (!desktop() || !platform) {
        // Web 降级：返回可读空态，about 面板能正常渲染而不是抛错。
        return {
          phase: "idle",
          enabled: false,
          source: "web",
          checkedAt: Date.now(),
        };
      }
      if (payload?.fresh && platform.executeDesktopCommand) {
        // 检查结果经 onUpdateCheckResult 异步推送；这里仅触发，随后读当前状态。
        await platform.executeDesktopCommand("checkForUpdates");
      }
      const state = platform.getUpdateState
        ? await platform.getUpdateState()
        : null;
      return mapUpdateState(state);
    },

    async updateInstall() {
      const platform = deps.platform;
      if (!desktop() || !platform?.downloadUpdate) {
        refuse("宿主更新只在桌面版提供。");
      }
      await platform!.downloadUpdate!();
      await platform!.quitAndInstallUpdate?.();
      return { ok: true };
    },

    /* ---------- Computer Use 权限 / 截图 ---------- */

    async computerSystemStatus() {
      if (!desktop() || !deps.cuaPermissionService) {
        return { enabled: false, reason: "web" };
      }
      return await deps.cuaPermissionService.getStatus(
        deps.workspacePath,
        deps.workspaceIdentity,
        { probeScreenCapture: true },
      );
    },

    async computerPermission(payload: { permission?: string } | null) {
      const platform = deps.platform;
      if (!desktop() || !platform?.openCuaPermissionOnboarding) {
        refuse("Computer Use 权限引导只在桌面版提供。");
      }
      const result = await platform!.openCuaPermissionOnboarding!(
        payload?.permission ? { kind: payload.permission } : undefined,
      );
      return { ok: true, result };
    },

    async computerShot(payload: { attachmentId?: string } | null) {
      const platform = deps.platform;
      if (!desktop() || !platform?.captureWindowScreenshot) {
        refuse("屏幕截图只在桌面版提供。");
      }
      const shot = await platform!.captureWindowScreenshot!();
      return shot
        ? {
            attachmentId: payload?.attachmentId,
            dataBase64: shot.dataBase64,
            filename: shot.filename,
          }
        : { ok: false };
    },

    /* ---------- 模型供应商（读写走 providerSettingsService） ---------- */

    async providerKey(payload: { provider?: string; value?: string } | null) {
      const service = deps.providerSettingsService;
      if (!service) {
        refuse("模型供应商设置不可用。");
      }
      const provider = payload?.provider;
      const value = payload?.value;
      if (!provider || value === undefined) return { ok: false };
      const view = await service!.getView();
      const entry = view.providers.find((p) => p.providerId === provider);
      if (!entry) return { ok: false, reason: "not-found" };
      const personal = (entry.personalConfig ?? {}) as Record<string, unknown>;
      const access = (typeof personal.access === "object" && personal.access
        ? personal.access
        : {}) as Record<string, unknown>;
      await service!.savePersonalProviderOverlay(provider, {
        ...personal,
        access: { ...access, type: "apiKey", apiKey: value },
      });
      return { ok: true };
    },

    async providerAdd(payload: unknown) {
      const service = deps.providerSettingsService;
      if (!service) {
        refuse("模型供应商设置不可用。");
      }
      const created = await service!.createPersonalProvider(
        (payload ?? undefined) as never,
      );
      return { ok: true, provider: created };
    },

    async providerRemove(payload: { provider?: string } | null) {
      const service = deps.providerSettingsService;
      if (!service) {
        refuse("模型供应商设置不可用。");
      }
      if (!payload?.provider) return { ok: false };
      await service!.deletePersonalProvider(payload.provider);
      return { ok: true };
    },

    async providerModels() {
      if (!deps.providerSettingsService) return { providers: [] };
      const view = await deps.providerSettingsService.getView();
      return {
        providers: view.providers.map((p) => ({
          providerId: p.providerId,
          providerName: p.providerName,
          models: p.models ?? [],
        })),
      };
    },

    /* ---------- IM 机器人（botsService，桌面/Web 服务均可用） ---------- */

    async imStatus() {
      if (!deps.botsService?.getStatus) {
        return { botsCount: 0, enabledBotsCount: 0, contextsCount: 0, botRuntime: [] };
      }
      return await deps.botsService.getStatus();
    },

    async imList() {
      if (!deps.botsService?.listBots) return { bots: [] };
      return { bots: await deps.botsService.listBots() };
    },

    async imAdd(payload: unknown) {
      const service = deps.botsService;
      if (!service?.saveBot) {
        refuse("IM 机器人由宿主侧栏管理，请在侧栏「机器人」里添加。");
      }
      await service!.saveBot!(payload);
      return { ok: true };
    },

    async imUpdate(payload: unknown) {
      const service = deps.botsService;
      if (!service?.saveBot) {
        refuse("IM 机器人由宿主侧栏管理。");
      }
      await service!.saveBot!(payload);
      return { ok: true };
    },

    async imRemove(payload: { id?: string } | null) {
      if (!deps.botsService?.deleteBot || !payload?.id) return { ok: false };
      await deps.botsService.deleteBot(payload.id);
      return { ok: true };
    },

    async imTest(payload: { id?: string } | null) {
      if (!deps.botsService?.testBot || !payload?.id) return { ok: false };
      return await deps.botsService.testBot(payload.id);
    },

    async imBindCode(payload: unknown) {
      const service = deps.botsService;
      if (!service?.createBindCode) {
        refuse("IM 配对码只在桌面版提供。");
      }
      return await service!.createBindCode!(payload);
    },

    async imLoginStart(payload: { domain?: string } | null) {
      if (!deps.botsService) refuse("IM 登录只在桌面版提供。");
      if (payload?.domain === "weixin") {
        return await deps.botsService!.beginWeixinRegistration?.() ?? { ok: false };
      }
      return await deps.botsService!.beginFeishuRegistration?.({
        domain: payload?.domain === "lark" ? "lark" : "feishu",
      }) ?? { ok: false };
    },

    async imLoginWait(payload: unknown) {
      if (!deps.botsService) refuse("IM 登录只在桌面版提供。");
      const service = deps.botsService!;
      return service.pollWeixinRegistration
        ? await service.pollWeixinRegistration(payload)
        : await service.pollFeishuRegistration?.(payload) ?? { ok: false };
    },

    /* ---------- 内嵌浏览器 ---------- */

    async browserTakeover() {
      const platform = deps.platform;
      if (!desktop() || !platform?.captureBrowserGuestPage) {
        refuse("Bot 内嵌浏览器在 Web 版不可用。");
      }
      return { ok: true, page: await platform!.captureBrowserGuestPage!() };
    },

    async browserStop() {
      // 浏览器面板由主视图管理；停机在这里只是撤回接管标记，无副作用。
      return { ok: true };
    },

    async browserGiveBack() {
      return { ok: true };
    },

    /* ---------- 空端点真实语义 ---------- */

    /** 附件文本：优先内联文本，其次本地存档；不越过权限边界读宿主文件。 */
    async fileText(payload: { file?: unknown } | null) {
      const file = payload?.file;
      if (typeof file === "string") return { text: file, whole: true };
      if (file && typeof file === "object") {
        const record = file as { text?: unknown; content?: unknown };
        if (typeof record.text === "string") return { text: record.text, whole: true };
        if (typeof record.content === "string") return { text: record.content, whole: true };
      }
      return { text: "" };
    },

    /** Bot 间交换：本地存档，按 a / b 会话 id 过滤。 */
    async exchange(payload: { a?: string; b?: string } | null) {
      const rows = readLocal<ExchangeRow[]>(EXCHANGE_KEY, []);
      const a = payload?.a;
      const b = payload?.b;
      if (!a && !b) return rows;
      return rows.filter(
        (row) =>
          (!a || row.from === a || row.to === a) &&
          (!b || row.from === b || row.to === b),
      );
    },

    /** 某条交换记录的正文。 */
    async exchangeText(payload: { id?: string } | null) {
      const rows = readLocal<ExchangeRow[]>(EXCHANGE_KEY, []);
      const row = rows.find((entry) => entry.id === payload?.id);
      return { text: row?.text ?? "", whole: true };
    },

    /** 深层视图卡片应答：记录到本地，返回可读成功。 */
    async viewReply(payload: Record<string, unknown> | null) {
      if (!payload?.viewId) return { ok: false };
      const rows = readLocal<Array<Record<string, unknown>>>(VIEW_REPLY_KEY, []);
      rows.push({ ...payload, at: Date.now() });
      writeLocal(VIEW_REPLY_KEY, rows);
      return { ok: true };
    },

    /** 学习卡片应答：记录批准 / 拒绝到本地。 */
    async learningAnswer(payload: { id?: string; approve?: boolean } | null) {
      if (!payload?.id) return { ok: false };
      const rows = readLocal<Array<Record<string, unknown>>>(LEARNING_KEY, []);
      rows.push({ id: payload.id, approve: payload.approve === true, at: Date.now() });
      writeLocal(LEARNING_KEY, rows);
      return { ok: true };
    },

    /** 放弃交接：停止该会话的生成。 */
    async abandonWork(payload: { id?: string } | null) {
      const taskId = payload?.id;
      if (taskId) await deps.stopGeneration({ taskId });
      return { ok: true };
    },

    /** 删除 by-the-way 卡片：本地 dismissed 集合。 */
    async btwDelete(payload: { cardId?: string; id?: string } | null) {
      const id = payload?.cardId ?? payload?.id;
      if (!id) return { ok: true };
      const dismissed = readLocal<string[]>(BTW_DISMISSED_KEY, []);
      if (!dismissed.includes(id)) {
        dismissed.push(id);
        writeLocal(BTW_DISMISSED_KEY, dismissed);
      }
      return { ok: true };
    },
  };
}

export type PlatformGroups = ReturnType<typeof createPlatformGroups>;
