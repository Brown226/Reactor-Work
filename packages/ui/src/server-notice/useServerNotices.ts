import { useCallback, useEffect } from "react";
import type { IServiceAccessor } from "@zcode/services";
import {
  browserGlobalNoticeStore,
  type GlobalNoticeEnvelope,
  type GlobalNoticeStore,
} from "@/global-notice/globalNoticeStore.js";
import {
  SERVER_NOTICE_TYPE,
  parseServerNoticeList,
  pickServerNotice,
  readServerNoticePayload,
  toGlobalNotice,
  type ServerNoticeItem,
} from "./serverNotice.js";

/**
 * 轮询节奏。
 *
 * 公告是“服务端主动告知”的语义，太重会浪费企业内网带宽，太轻又赶不上“服务即将暂停”
 * 这种时效；一分钟是两者都能接受的点，窗口不可见时还会整体暂停。
 */
export const SERVER_NOTICE_POLL_INTERVAL_MS = 60_000;

const PENDING_READS_KEY = "zcode:server-notice:pending-reads";
const MAX_PENDING_READS = 50;

/** reactorServerService 上可能还不存在的可选能力，运行时按方法存在与否降级。 */
type NoticeCapableService = {
  listActiveNotices?: (platform: "desktop" | "web") => Promise<unknown>;
  listCriticalNotices?: (platform: "desktop" | "web") => Promise<unknown>;
  markNoticeRead?: (noticeId: number) => Promise<void>;
};

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 隐私模式或配额满时退化为“仅本次会话有效”，不影响已阅的即时反馈。
  }
}

/** 已阅上报失败的待重试队列：本地已经让公告消失，服务端记录不能就这么丢了。 */
export function readPendingNoticeReads(): number[] {
  const raw = readStorage(PENDING_READS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  } catch {
    return [];
  }
}

export function writePendingNoticeReads(ids: readonly number[]): void {
  if (ids.length === 0) {
    try {
      window.localStorage.removeItem(PENDING_READS_KEY);
    } catch {
      // 忽略：下一次读取自然是空。
    }
    return;
  }
  writeStorage(PENDING_READS_KEY, JSON.stringify(ids.slice(0, MAX_PENDING_READS)));
}

export function enqueuePendingNoticeRead(noticeId: number): void {
  const pending = readPendingNoticeReads();
  if (pending.includes(noticeId)) return;
  writePendingNoticeReads([noticeId, ...pending]);
}

/**
 * 本地挡掉“已点已阅但还没上报成功”的公告。
 *
 * 公开的 critical 旁路没有用户维度，服务端过滤不了；不在这里补一刀，
 * 用户点了已阅、下一次轮询又会被同一条弹一次。
 */
export function excludePendingReads(
  notices: readonly ServerNoticeItem[],
): ServerNoticeItem[] {
  const pending = new Set(readPendingNoticeReads());
  if (pending.size === 0) return [...notices];
  return notices.filter((item) => !pending.has(item.id));
}

/**
 * 把一轮服务端结果落到全局通知槽位。
 *
 * 抽成纯函数便于单测：它只依赖 store 的快照与输入列表，不碰计时器或网络。
 */
export function applyServerNotices(
  store: GlobalNoticeStore,
  notices: readonly ServerNoticeItem[],
  now = Date.now(),
): void {
  const state = store.getSnapshot();
  const latest = state.latest;
  // 槽位被别处的通知占着（例如本地分享卡）时本轮让位：直接 publish 会把那条顶掉。
  if (latest && latest.type !== SERVER_NOTICE_TYPE) return;
  const target = pickServerNotice(notices, state, now);
  if (!target) {
    if (latest) store.clear();
    return;
  }
  const envelope = toGlobalNotice(target, now);
  if (latest?.noticeId === envelope.noticeId) return;
  store.publish(envelope);
}

/**
 * 把一次“已阅”落到服务端；失败就留在本地队列等下一轮重试。
 *
 * 抽成独立函数是为了可测：这段逻辑一旦静默失败，用户会看到关不掉的公告。
 */
export async function persistNoticeRead(
  markRead: ((noticeId: number) => Promise<void>) | undefined,
  noticeId: number,
): Promise<void> {
  if (typeof markRead !== "function") return;
  try {
    await markRead(noticeId);
  } catch {
    enqueuePendingNoticeRead(noticeId);
  }
}

/**
 * 订阅服务端运营公告，并提供“已阅”动作。
 *
 * 失败时保持现状而不是清空：公告的价值在“服务异常时仍然可见”，一次超时就把提示抹掉
 * 正好与该目的相反。
 */
export function useServerNotices(options: {
  service: IServiceAccessor["reactorServerService"] | undefined;
  platform: "desktop" | "web";
  store?: GlobalNoticeStore | null;
  intervalMs?: number;
}): { acknowledge: (notice: GlobalNoticeEnvelope) => void } {
  const {
    service,
    platform,
    store = browserGlobalNoticeStore,
    intervalMs = SERVER_NOTICE_POLL_INTERVAL_MS,
  } = options;
  const capable = service as NoticeCapableService | undefined;

  const acknowledge = useCallback(
    (notice: GlobalNoticeEnvelope) => {
      if (!store) return;
      const payload = readServerNoticePayload(notice);
      // 先让界面消失：确认动作必须有即时反馈，网络往返不能挡在前面。
      store.dismiss(notice.noticeId);
      const noticeId = payload?.noticeId;
      if (noticeId === null || noticeId === undefined) return;
      void persistNoticeRead(capable?.markNoticeRead, noticeId);
    },
    [capable, store],
  );

  useEffect(() => {
    if (!service || !store) return;
    if (typeof capable?.listActiveNotices !== "function") return;

    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const flushPending = async (): Promise<void> => {
      const pending = readPendingNoticeReads();
      if (pending.length === 0) return;
      const remaining: number[] = [];
      for (const noticeId of pending) {
        try {
          await capable.markNoticeRead?.(noticeId);
        } catch {
          remaining.push(noticeId);
        }
      }
      writePendingNoticeReads(remaining);
    };

    const sync = async (): Promise<void> => {
      try {
        await flushPending();
        let raw: unknown;
        try {
          raw = await capable.listActiveNotices?.(platform);
        } catch {
          // 登录态不可用（未登录/令牌过期）或接口异常：降级到公开的 critical 旁路。
          // 这条通道没有用户维度，所以只可能拿到停服级别的消息。
          raw = await capable.listCriticalNotices?.(platform);
        }
        if (disposed || raw === undefined) return;
        // 已点已阅但还没上报成功的，本地先挡住：公开旁路无法按人过滤，只能在这里补。
        applyServerNotices(store, excludePendingReads(parseServerNoticeList(raw)));
      } catch {
        // 两条通道都失败时保留上一次的公告，不让提示先于服务消失。
      }
    };

    const schedule = (): void => {
      timer = setTimeout(() => {
        void (async () => {
          if (document.visibilityState === "visible") await sync();
          if (!disposed) schedule();
        })();
      }, intervalMs);
    };

    const onVisibilityChange = (): void => {
      if (document.visibilityState === "visible") void sync();
    };

    void sync();
    schedule();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [service, capable, platform, store, intervalMs]);

  return { acknowledge };
}