import { describe, expect, it } from "vitest";
import {
  createGlobalNoticeStore,
  type GlobalNoticeStorage,
} from "@/global-notice/globalNoticeStore.js";
import {
  SERVER_NOTICE_DISMISS_COOLDOWN_MS,
  SERVER_NOTICE_TYPE,
  parseServerNoticeList,
  pickServerNotice,
  readServerNoticePayload,
  toGlobalNotice,
  type ServerNoticeItem,
} from "@/server-notice/serverNotice.js";
import {
  applyServerNotices,
  enqueuePendingNoticeRead,
  excludePendingReads,
  persistNoticeRead,
  readPendingNoticeReads,
  writePendingNoticeReads,
} from "@/server-notice/useServerNotices.js";

function createMemoryStorage(): GlobalNoticeStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function createStore(now: () => number = () => Date.now()) {
  return createGlobalNoticeStore({ storage: createMemoryStorage(), now });
}

function notice(overrides: Partial<ServerNoticeItem> = {}): ServerNoticeItem {
  return {
    id: 1,
    dedupeKey: "notice:1:100",
    titleZh: "服务将在今晚 22:00 暂停",
    titleEn: "Service paused at 22:00",
    bodyZh: "请提前保存工作。",
    bodyEn: "Save your work in advance.",
    level: "warning",
    display: "banner",
    startsAt: null,
    endsAt: null,
    updatedAt: "2026-12-15T10:00:00.000Z",
    ...overrides,
  };
}

describe("parseServerNoticeList", () => {
  it("丢弃缺少关键字段的条目，保留其余", () => {
    const parsed = parseServerNoticeList({
      notices: [
        { id: 1, dedupeKey: "k1", titleZh: "标题", bodyZh: "正文" },
        { id: 2, dedupeKey: "", titleZh: "缺 key" },
        { dedupeKey: "k3", titleZh: "缺 id" },
        { id: 4, dedupeKey: "k4", titleZh: "" },
        "not-an-object",
      ],
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.id).toBe(1);
  });

  it("未知 level/display 回落到安全默认值", () => {
    const [parsed] = parseServerNoticeList({
      notices: [{ id: 1, dedupeKey: "k", titleZh: "标题", level: "boom", display: "x" }],
    });
    expect(parsed?.level).toBe("info");
    expect(parsed?.display).toBe("banner");
  });
});

describe("toGlobalNotice", () => {
  it("critical 提升优先级，dialog 允许打断低优先级通知", () => {
    const envelope = toGlobalNotice(
      notice({ level: "critical", display: "dialog" }),
      1000,
    );
    expect(envelope.type).toBe(SERVER_NOTICE_TYPE);
    expect(envelope.priority).toBe("high");
    expect(envelope.interruptPolicy).toBe("replace-lower-priority");
    expect(envelope.noticeId).toBe("server-announcement:1:2026-12-15T10:00:00.000Z");
  });

  it("有结束时间时写 expiresAt，并把关闭冷却设成非零", () => {
    const envelope = toGlobalNotice(
      notice({ endsAt: "2026-12-15T14:00:00.000Z" }),
      1000,
    );
    expect(envelope.expiresAt).toBe(Date.parse("2026-12-15T14:00:00.000Z"));
    expect(envelope.dismissPolicy).toEqual({
      kind: "cooldown",
      cooldownMs: SERVER_NOTICE_DISMISS_COOLDOWN_MS,
    });
  });
});

describe("pickServerNotice", () => {
  it("跳过处于关闭冷却期内的公告", () => {
    const store = createStore(() => 10_000);
    store.publish(toGlobalNotice(notice(), 10_000));
    store.dismiss("server-announcement:1:2026-12-15T10:00:00.000Z");

    const picked = pickServerNotice(
      [notice(), notice({ id: 2, dedupeKey: "notice:2:200" })],
      store.getSnapshot(),
      10_000,
    );
    expect(picked?.id).toBe(2);
  });
});

describe("applyServerNotices", () => {
  it("首次拉取时发布最高优先级的一条", () => {
    const store = createStore(() => 10_000);
    applyServerNotices(store, [notice({ level: "critical" })], 10_000);
    const visible = store.getVisible();
    expect(visible?.type).toBe(SERVER_NOTICE_TYPE);
    expect(visible?.payload.level).toBe("critical");
  });

  it("内容未变化时不重复发布", () => {
    const store = createStore(() => 10_000);
    applyServerNotices(store, [notice()], 10_000);
    const first = store.getSnapshot().latest;
    applyServerNotices(store, [notice()], 20_000);
    expect(store.getSnapshot().latest).toBe(first);
  });

  it("服务端撤回公告后清空展示位", () => {
    const store = createStore(() => 10_000);
    applyServerNotices(store, [notice()], 10_000);
    expect(store.getVisible()).not.toBeNull();
    applyServerNotices(store, [], 20_000);
    expect(store.getVisible()).toBeNull();
  });

  it("槽位被其他类型通知占用时让位，不覆盖", () => {
    const store = createStore(() => 10_000);
    store.publish({
      ...toGlobalNotice(notice(), 10_000),
      noticeId: "highspeed",
      type: "highspeed-share",
      dedupeKey: "highspeed-1",
    });
    applyServerNotices(store, [notice()], 10_000);
    expect(store.getVisible()?.type).toBe("highspeed-share");
  });
});

describe("已阅上报", () => {
  it("通知里带上服务端主键，供已阅接口回传", () => {
    const envelope = toGlobalNotice(notice({ id: 42 }), 1000);
    const payload = readServerNoticePayload(envelope);
    expect(payload?.noticeId).toBe(42);
  });

  it("待上报队列去重，并能在成功清空后移除", () => {
    writePendingNoticeReads([]);
    enqueuePendingNoticeRead(7);
    enqueuePendingNoticeRead(7);
    enqueuePendingNoticeRead(9);
    expect(readPendingNoticeReads()).toEqual([9, 7]);

    writePendingNoticeReads([]);
    expect(readPendingNoticeReads()).toEqual([]);
  });

  it("损坏的队列内容按空处理，不影响启动", () => {
    window.localStorage.setItem("zcode:server-notice:pending-reads", "{not-json");
    expect(readPendingNoticeReads()).toEqual([]);
    window.localStorage.removeItem("zcode:server-notice:pending-reads");
  });

  it("待上报的公告在本地被挡住，避免公开通道重复弹", () => {
    writePendingNoticeReads([]);
    enqueuePendingNoticeRead(2);
    const visible = excludePendingReads([notice({ id: 1 }), notice({ id: 2, dedupeKey: "k2" })]);
    expect(visible.map((item) => item.id)).toEqual([1]);
    writePendingNoticeReads([]);
  });

  it("上报失败时落到重试队列，界面不会下次又弹", async () => {
    writePendingNoticeReads([]);
    await persistNoticeRead(async () => {
      throw new Error("401");
    }, 5);
    expect(readPendingNoticeReads()).toEqual([5]);
    writePendingNoticeReads([]);
  });

  it("上报成功不产生队列残留", async () => {
    writePendingNoticeReads([]);
    let called = 0;
    await persistNoticeRead(async () => {
      called += 1;
    }, 5);
    expect(called).toBe(1);
    expect(readPendingNoticeReads()).toEqual([]);
  });

  it("没有服务端能力时不做无意义的排队", async () => {
    writePendingNoticeReads([]);
    await persistNoticeRead(undefined, 5);
    expect(readPendingNoticeReads()).toEqual([]);
  });
});