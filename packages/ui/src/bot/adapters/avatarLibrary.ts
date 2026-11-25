/**
 * [本地定制] Agents 集群的头像库端点（DS-Bot 的 avatar-library / avatar-import / avatar-delete）。
 *
 * 为什么放 localStorage：DS-Bot 的头像库是宿主 state 里的一组 emoji / data URL，
 * Reactor 没有对应实体；头像属于展示人格，与 persona（`reactor-bot-persona-v1`）
 * 同一策略，等产品形态确定再升级成 Host 表。
 *
 * 从 botStore.ts 拆出来是为了守住单文件行数上限（见 .oxlintrc 的 max-lines）。
 */

const AVATAR_LIBRARY_KEY = "reactor-bot-avatars-v1";

export interface StoredAvatar {
  id: string;
  /** 图片 data URL。字段名必须是 image：vendor/avatar-library.js:132 读 `entry.image`。 */
  image: string;
  name?: string;
}

export function readAvatarLibrary(): StoredAvatar[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const rows =
      JSON.parse(localStorage.getItem(AVATAR_LIBRARY_KEY) ?? "[]") ?? [];
    return Array.isArray(rows) ? (rows as StoredAvatar[]) : [];
  } catch {
    return [];
  }
}

export function writeAvatarLibrary(value: StoredAvatar[]): void {
  try {
    localStorage?.setItem(AVATAR_LIBRARY_KEY, JSON.stringify(value));
  } catch {
    /* 配额满 / 隐私模式：头像库退回空态，不影响 Agent 本身。 */
  }
}

/**
 * 头像端点组。
 *
 * 分页契约来自 vendor/ds-bot-client/avatar-library.js:57-61：`loadLibrary` 读
 * `{ items, total, next }`（早前返回 `{ avatars }` 等于永远空列表）；导入按批调用，
 * 每张 `{ name, image }`（image 是 data URL），读回 `{ imported, duplicates, failed }`。
 */
export function createAvatarGroups() {
  return {
    async avatarLibrary(payload: { offset?: number; limit?: number } | null) {
      const all = readAvatarLibrary();
      const offset = Math.max(0, payload?.offset ?? 0);
      const limit =
        payload?.limit && payload.limit > 0 ? payload.limit : all.length;
      const items = all.slice(offset, offset + limit);
      return { items, total: all.length, next: offset + items.length };
    },

    async avatarImport(
      payload: {
        items?: Array<{ name?: string; image?: string }>;
        dataUrl?: string;
        name?: string;
      } | null,
    ) {
      // 单张 `{ dataUrl, name }` 的旧形状也保留，便于其它入口复用。
      const incoming = Array.isArray(payload?.items)
        ? payload.items
        : payload?.dataUrl
          ? [{ name: payload.name, image: payload.dataUrl }]
          : [];
      if (incoming.length === 0) {
        throw Object.assign(new Error("缺少图片数据"), { code: "bot/invalid" });
      }
      const existing = readAvatarLibrary();
      const seen = new Set(existing.map((item) => item.image));
      const imported: StoredAvatar[] = [];
      const duplicates: Array<{ name?: string }> = [];
      const failed: Array<{ name?: string; reason: string }> = [];
      for (const entry of incoming) {
        const url = entry?.image;
        if (!url) {
          failed.push({ name: entry?.name, reason: "缺少图片数据" });
          continue;
        }
        if (seen.has(url)) {
          duplicates.push({ name: entry?.name });
          continue;
        }
        seen.add(url);
        imported.push({
          id: `avatar-${Date.now()}-${imported.length}`,
          image: url,
          name: entry?.name ?? "",
        });
      }
      if (imported.length > 0) writeAvatarLibrary([...existing, ...imported]);
      return { imported, duplicates, failed };
    },

    async avatarDelete(payload: { id?: string } | null) {
      if (!payload?.id) return { ok: false };
      writeAvatarLibrary(
        readAvatarLibrary().filter((item) => item.id !== payload.id),
      );
      return { ok: true };
    },
  };
}
