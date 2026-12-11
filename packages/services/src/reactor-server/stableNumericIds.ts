/**
 * UUID → 旧 UI 数字 id：同一进程内同 UUID 恒定，FNV 冲突时线性探测。
 *
 * 这是纯展示适配层（旧契约的 id 是 number）：数字 id **只在本进程内稳定**，
 * 不能持久化，也不能当跨会话/跨设备的关联键——真实身份始终是 UUID。
 */
export interface StableNumericIds {
  get(uuid: string): number;
  keyOf(id: number): string | undefined;
}

export function createStableNumericIds(): StableNumericIds {
  const byUuid = new Map<string, number>();
  const byId = new Map<number, string>();

  function hashUuid(uuid: string): number {
    let hash = 0x811c9dc5;
    for (const byte of Buffer.from(uuid, "utf8")) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) & 0x7fffffff || 1;
  }

  return {
    get(uuid) {
      const existing = byUuid.get(uuid);
      if (existing !== undefined) return existing;
      let candidate = hashUuid(uuid);
      while (byId.has(candidate) && byId.get(candidate) !== uuid) {
        candidate = candidate >= 0x7fffffff ? 1 : candidate + 1;
      }
      byUuid.set(uuid, candidate);
      byId.set(candidate, uuid);
      return candidate;
    },
    keyOf(id) {
      return byId.get(id);
    },
  };
}
