import type {
  GlobalNoticeEnvelope,
  PersistedGlobalNoticeState,
} from "@/global-notice/globalNoticeStore.js";

/** 服务端运营公告在全局通知里的类型标识；GlobalNoticeSurface 不处理它，由 ServerNoticeSurface 独占。 */
export const SERVER_NOTICE_TYPE = "server-announcement";
export const SERVER_NOTICE_SCHEMA_VERSION = 1;

/**
 * 关闭后多久内不再打扰同一条公告。
 *
 * 不能是 0：store 的抑制位是按 `dismissedUntilByKey > now` 重算的，冷却为 0 会让每次轮询
 * 都把刚关掉的公告重新弹出来。内容更新会换 dedupeKey，因此改过的公告仍能重新出现。
 */
export const SERVER_NOTICE_DISMISS_COOLDOWN_MS = 12 * 60 * 60 * 1000;

export type ServerNoticeLevel = "info" | "warning" | "critical";
export type ServerNoticeDisplay = "banner" | "dialog";

/**
 * 服务端 /api/v1/notices/active 下发的单条公告。
 *
 * 这里刻意不复用 @zcode/services 的 DTO：UI 只依赖这层窄接口，服务端字段演进时
 * 编译期不会被跨包类型牵着走。
 */
export interface ServerNoticeItem {
  id: number;
  dedupeKey: string;
  titleZh: string;
  titleEn: string | null;
  bodyZh: string;
  bodyEn: string | null;
  level: ServerNoticeLevel;
  display: ServerNoticeDisplay;
  startsAt: string | null;
  endsAt: string | null;
  updatedAt: string;
}

export interface ServerNoticeList {
  notices: readonly ServerNoticeItem[];
  revision: string;
}

function normalizeLevel(value: unknown): ServerNoticeLevel {
  return value === "warning" || value === "critical" ? value : "info";
}

function normalizeDisplay(value: unknown): ServerNoticeDisplay {
  return value === "dialog" ? "dialog" : "banner";
}

function normalizeText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normalizeOptionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function normalizeTime(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function normalizeId(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 把未知输入收敛成合法公告列表；单条字段损坏只丢那一条，不连坐整批。 */
export function parseServerNoticeList(raw: unknown): ServerNoticeItem[] {
  if (!raw || typeof raw !== "object") return [];
  const entries = (raw as { notices?: unknown }).notices;
  if (!Array.isArray(entries)) return [];
  const items: ServerNoticeItem[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = normalizeId(record.id);
    const dedupeKey = normalizeText(record.dedupeKey);
    const titleZh = normalizeText(record.titleZh);
    const bodyZh = normalizeText(record.bodyZh);
    if (id === null || !dedupeKey || !titleZh) continue;
    items.push({
      id,
      dedupeKey,
      titleZh,
      titleEn: normalizeOptionalText(record.titleEn),
      bodyZh,
      bodyEn: normalizeOptionalText(record.bodyEn),
      level: normalizeLevel(record.level),
      display: normalizeDisplay(record.display),
      startsAt: normalizeTime(record.startsAt),
      endsAt: normalizeTime(record.endsAt),
      updatedAt: normalizeText(record.updatedAt),
    });
  }
  return items;
}

export function toGlobalNotice(
  item: ServerNoticeItem,
  now: number,
): GlobalNoticeEnvelope {
  const expiresAt = item.endsAt ? Date.parse(item.endsAt) : Number.NaN;
  return {
    // noticeId 带 updatedAt：管理端改了正文后 store 会按新 id 重新展示，而不是当成同一条。
    noticeId: `${SERVER_NOTICE_TYPE}:${item.id}:${item.updatedAt}`,
    dedupeKey: item.dedupeKey,
    type: SERVER_NOTICE_TYPE,
    schemaVersion: SERVER_NOTICE_SCHEMA_VERSION,
    scope: "user",
    priority: item.level === "critical" ? "high" : item.level === "warning" ? "normal" : "low",
    interruptPolicy: item.display === "dialog" ? "replace-lower-priority" : "passive",
    createdAt: now,
    ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
    payload: {
      // 已阅上报需要服务端主键；noticeId 是带版本的复合串，不能直接回传。
      noticeId: item.id,
      titleZh: item.titleZh,
      titleEn: item.titleEn,
      bodyZh: item.bodyZh,
      bodyEn: item.bodyEn,
      level: item.level,
      display: item.display,
    },
    actions: [],
    dismissPolicy: {
      kind: "cooldown",
      cooldownMs: SERVER_NOTICE_DISMISS_COOLDOWN_MS,
    },
    persistencePolicy: "latest-only",
    source: "server",
    revision: 1,
  };
}

/**
 * 从通知上下文里取出可以安全渲染的公告内容。
 *
 * 持久化的 payload 可能来自旧版本或被手改过，这里全部按未知输入处理。
 */
export function readServerNoticePayload(notice: GlobalNoticeEnvelope): {
  noticeId: number | null;
  title: string;
  titleAlt: string | null;
  body: string;
  bodyAlt: string | null;
  level: ServerNoticeLevel;
  display: ServerNoticeDisplay;
} | null {
  if (notice.type !== SERVER_NOTICE_TYPE) return null;
  const payload = notice.payload;
  const title = normalizeText(payload.titleZh).trim();
  if (!title) return null;
  return {
    noticeId: normalizeId(payload.noticeId),
    title,
    titleAlt: normalizeOptionalText(payload.titleEn),
    body: normalizeText(payload.bodyZh),
    bodyAlt: normalizeOptionalText(payload.bodyEn),
    level: normalizeLevel(payload.level),
    display: normalizeDisplay(payload.display),
  };
}

/** 用户已经关掉、且仍在冷却期内的公告不再占用展示位。 */
export function isServerNoticeSuppressed(
  state: PersistedGlobalNoticeState,
  dedupeKey: string,
  now: number,
): boolean {
  if (state.requiresPublishAfterDismissalByKey[dedupeKey]) return true;
  return (state.dismissedUntilByKey[dedupeKey] ?? 0) > now;
}

/**
 * 选出本轮应该展示的那一条：服务端顺序即优先级（critical → warning → info），
 * 跳过已被用户关闭的，避免“关掉第一条后第二条永远不出现”。
 */
export function pickServerNotice(
  items: readonly ServerNoticeItem[],
  state: PersistedGlobalNoticeState,
  now: number,
): ServerNoticeItem | null {
  for (const item of items) {
    if (!isServerNoticeSuppressed(state, item.dedupeKey, now)) return item;
  }
  return null;
}

/** 语言选择：英文界面优先英文标题，缺失时回落中文，避免出现空白横幅。 */
export function resolveServerNoticeText(
  notice: ReturnType<typeof readServerNoticePayload>,
  locale: string,
): { title: string; body: string } | null {
  if (!notice) return null;
  const preferEnglish = locale.toLowerCase().startsWith("en");
  return {
    title: preferEnglish && notice.titleAlt ? notice.titleAlt : notice.title,
    body: preferEnglish && notice.bodyAlt ? notice.bodyAlt : notice.body,
  };
}