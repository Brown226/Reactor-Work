/**
 * 「采纳这条修改建议」的标记（全局 store，按会话 scope 隔离）。
 *
 * 为什么要有它：一轮审查可能给出几十条问题，用户是在**读**的过程中逐条拍板「这条改、那条不改」，
 * 拍完才想「把我标记的一次性改掉」。标记就是这个决定过程的载体 —— 它是**用户的决定**，
 * 不是审查结果的派生数据，所以既不能塞进工具结果里，也不能只在某个组件的 useState 里活着
 * （面板、定位卡、后续发出的消息三处都要读同一份）。
 *
 * 生命周期：随审查会话存在，用户随时可清空；按 scope 落一份 sessionStorage，
 * 渲染进程重载后仍能恢复同一会话的采纳决定（不下发到磁盘，也不跨窗口共享）。
 */
import { create } from "zustand";
import type { ReviewQuoteMarkTarget } from "@/lib/quoteSearch.js";

export type ReviewMark = ReviewQuoteMarkTarget & {
  /** 用户拍板的时间：指令与提示块按这个顺序给，不让模型自己重排 */
  markedAt: number;
};

interface ReviewMarksState {
  /** 当前标记所属的会话/工作区 scope；切换 scope 时清空旧标记，避免跨会话发送 */
  scopeKey: string | null;
  marks: Record<string, ReviewMark>;
  /** 面板挂载/会话切换时调用：scope 变化即丢弃上一会话的采纳决定 */
  ensureScope: (scopeKey: string) => void;
  /** 传 target + 时间戳：调用方不该关心 markedAt 这类存储细节 */
  toggle: (target: ReviewQuoteMarkTarget, markedAt?: number) => void;
  /** 批量采纳/取消：一次 set，避免逐条 toggle 触发 N 次订阅通知 */
  toggleMany: (targets: readonly ReviewQuoteMarkTarget[], markedAt?: number) => void;
  remove: (key: string) => void;
  clear: () => void;
}

const STORAGE_PREFIX = "reactor:review-marks:";

function readPersistedMarks(scopeKey: string): Record<string, ReviewMark> {
  try {
    if (typeof window === "undefined") return {};
    const raw = window.sessionStorage.getItem(STORAGE_PREFIX + scopeKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const marks: Record<string, ReviewMark> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const mark = value as Partial<ReviewMark>;
      if (typeof mark.key !== "string" || typeof mark.markedAt !== "number") continue;
      marks[key] = { ...(mark as ReviewMark) };
    }
    return marks;
  } catch {
    return {};
  }
}

function writePersistedMarks(scopeKey: string | null, marks: Record<string, ReviewMark>): void {
  try {
    if (!scopeKey || typeof window === "undefined") return;
    const storageKey = STORAGE_PREFIX + scopeKey;
    if (Object.keys(marks).length === 0) window.sessionStorage.removeItem(storageKey);
    else window.sessionStorage.setItem(storageKey, JSON.stringify(marks));
  } catch {
    /* 隐私模式/配额异常时退回内存状态 */
  }
}

export const useReviewMarksStore = create<ReviewMarksState>((set) => ({
  scopeKey: null,
  marks: {},
  ensureScope: (scopeKey) =>
    set((state) => {
      if (state.scopeKey === scopeKey) return {};
      return { scopeKey, marks: readPersistedMarks(scopeKey) };
    }),
  toggle: (target, markedAt = Date.now()) =>
    set((state) => {
      const next = { ...state.marks };
      if (next[target.key]) {
        delete next[target.key];
      } else {
        next[target.key] = { ...target, markedAt };
      }
      writePersistedMarks(state.scopeKey, next);
      return { marks: next };
    }),
  toggleMany: (targets, markedAt = Date.now()) =>
    set((state) => {
      if (targets.length === 0) return state;
      const allMarked = targets.every((target) => Boolean(state.marks[target.key]));
      const next = { ...state.marks };
      if (allMarked) {
        for (const target of targets) delete next[target.key];
        writePersistedMarks(state.scopeKey, next);
        return { marks: next };
      }
      let offset = 0;
      for (const target of targets) {
        if (next[target.key]) continue;
        next[target.key] = { ...target, markedAt: markedAt + offset };
        offset += 1;
      }
      writePersistedMarks(state.scopeKey, next);
      return { marks: next };
    }),
  remove: (key) =>
    set((state) => {
      if (!state.marks[key]) return state;
      const next = { ...state.marks };
      delete next[key];
      writePersistedMarks(state.scopeKey, next);
      return { marks: next };
    }),
  clear: () =>
    set((state) => {
      writePersistedMarks(state.scopeKey, {});
      return { marks: {} };
    }),
}));

/** 按标记时间排序的列表：指令与提示块都按用户拍板的顺序给，别让模型自己重排。 */
export function selectSortedReviewMarks(state: { marks: Record<string, ReviewMark> }): ReviewMark[] {
  return Object.values(state.marks).sort((left, right) => left.markedAt - right.markedAt);
}

export function selectReviewMarkByKey(
  state: { marks: Record<string, ReviewMark> },
  key: string,
): ReviewMark | null {
  return state.marks[key] ?? null;
}
