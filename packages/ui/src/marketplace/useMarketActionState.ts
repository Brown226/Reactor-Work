import { useCallback, useMemo, useState } from "react";

/**
 * 市场卡片的「按条目」动作状态机。
 *
 * 为什么需要：市场里的写操作（安装 / 卸载 / 授权）都是「服务端写入 + 重新拉目录」，
 * 一次往返几百毫秒到数秒。此前卡片在这段时间完全没有反馈，用户会重复点击，
 * 或以为没点上 —— 这不是动画问题，是状态缺失。
 *
 * 设计取舍：
 *   - 状态按条目 key 存在本地（Map），不进全局 store：卡片卸载即释放，失败也不污染目录数据。
 *   - 不做乐观「已安装」：安装关系的唯一真相在服务端（`skill_installs` / `/me/agents`），
 *     伪造成已安装会在 re-GET 后闪回，比没有反馈更糟。这里只做「进行中 / 失败可重试」。
 *   - 失败保留错误信息，供按钮 tooltip 与重试使用；成功后立即清空。
 */

export type MarketActionPhase = "idle" | "pending" | "error";

export interface MarketActionEntry {
  phase: MarketActionPhase;
  message?: string;
}

const IDLE: MarketActionEntry = { phase: "idle" };

export interface MarketActionState {
  read: (key: string) => MarketActionEntry;
  /** 执行一次动作；返回是否成功，失败不抛（调用方只需根据布尔值决定是否提示）。 */
  run: (key: string, action: () => Promise<unknown>) => Promise<boolean>;
  clear: (key: string) => void;
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useMarketActionState(): MarketActionState {
  const [entries, setEntries] = useState<Record<string, MarketActionEntry>>({});

  const write = useCallback((key: string, entry: MarketActionEntry) => {
    setEntries((previous) => ({ ...previous, [key]: entry }));
  }, []);

  const read = useCallback((key: string) => entries[key] ?? IDLE, [entries]);

  const run = useCallback(
    async (key: string, action: () => Promise<unknown>) => {
      write(key, { phase: "pending" });
      try {
        await action();
        write(key, IDLE);
        return true;
      } catch (error) {
        write(key, { phase: "error", message: toMessage(error) });
        return false;
      }
    },
    [write],
  );

  const clear = useCallback((key: string) => write(key, IDLE), [write]);

  return useMemo(() => ({ read, run, clear }), [clear, read, run]);
}
