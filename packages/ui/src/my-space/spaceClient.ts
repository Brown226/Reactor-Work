/**
 * 我的空间 API 客户端。
 *
 * 服务端契约见 docs/已完成/已完成-我的空间-方案-v1.md §4。所有请求走同源 `/api/space/*`
 * （Web 客户端由 @zcode/server 提供），因此不需要额外配置地址。
 */

export interface SpaceUsage {
  usedBytes: number;
  quotaBytes: number;
  trashBytes: number;
  byCategory: Record<string, number>;
}

export interface SpaceEntry {
  name: string;
  /**
   * 服务端返回 file / directory / other（other 是符号链接等特殊项，空间页不可进入）。
   * 早期前端类型写的是 "dir"，与服务端不一致会导致目录点不开，这里以服务端为准。
   */
  kind: "file" | "directory" | "other";
  size: number;
  mtime: string;
}

export interface SpaceEntriesResult {
  path: string;
  entries: SpaceEntry[];
  usage: SpaceUsage;
}

export interface SpaceTrashItem {
  id: string;
  name: string;
  size: number;
  deletedAt: string;
  fromPath: string;
}

export interface SpaceShareItem {
  token: string;
  path: string;
  createdAt: string;
  expiresAt: string;
  hasPassword: boolean;
  url: string;
}

export interface DwgPoint {
  x: number;
  y: number;
}

export interface DwgSegment {
  kind: string;
  layer: string;
  handle?: string;
  points: DwgPoint[];
}

export interface DwgSymbol {
  block: string;
  layer: string;
  insert: DwgPoint;
  rotation?: number;
}

/** 图纸里的文字实体：字段语义见 packages/server/src/user-space/dwg.ts 的注释。 */
export interface DwgTextEntity {
  text: string;
  /** MTEXT 去掉 {\f…} 格式控制码后的纯文本；TEXT 与 text 相同。 */
  plain?: string;
  layer: string;
  entityType: "TEXT" | "MTEXT" | string;
  handle?: string;
  insert: DwgPoint;
  /** 字高（CAD 单位），前端乘投影比例得到字号。 */
  height?: number;
  /** 旋转角（度，CAD 逆时针为正）。 */
  rotation?: number;
  /** TEXT 非默认对齐时的 "水平:垂直" 说明（如 Center:Middle）。 */
  anchor?: string | null;
  /** MTEXT 附着九宫格（如 TopLeft），决定锚点与基线偏移。 */
  attachment?: string | null;
}

/** 服务端 dwg-sidecar `graph` 命令的输出（详见 packages/server/src/user-space/dwg.ts）。 */
export interface DwgGraph {
  ok: true;
  command: "graph";
  version?: string;
  ms?: number;
  truncated?: boolean;
  symbols: DwgSymbol[];
  segments: DwgSegment[];
  textEntities: DwgTextEntity[];
  cached?: boolean;
}

/** 配额不足（HTTP 413）：UI 要据此高亮容量卡并给出清理建议。 */
export class SpaceQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpaceQuotaError";
  }
}

export class SpaceRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "SpaceRequestError";
  }
}

/**
 * 上传接口统一返回 `{ entry: { name, size }, path, usedBytes, quotaBytes }`。
 * 早期前端把响应体直接当 `{ name, size }`，导致 `uploaded.name === undefined`；
 * 聊天附件桥用它拼路径就变成「对话附件/undefined」，agent 读取失败。
 */
function parseUploadEntry(
  raw: string,
  status: number,
  fallbackSize: number,
): { name: string; size: number } {
  const parsed = JSON.parse(raw) as { entry?: { name?: unknown; size?: unknown } };
  const name = typeof parsed.entry?.name === "string" ? parsed.entry.name : "";
  if (!name) throw new SpaceRequestError("上传响应缺少文件名", status);
  const size = typeof parsed.entry?.size === "number" ? parsed.entry.size : fallbackSize;
  return { name, size };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (response.status === 413) {
    throw new SpaceQuotaError("空间不足，请清理回收站或删除文件");
  }
  if (!response.ok) {
    let message = `请求失败（${response.status}）`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string") message = body.error;
    } catch {
      // 非 JSON 响应（如文件流）保持通用文案
    }
    throw new SpaceRequestError(message, response.status);
  }
  return (await response.json()) as T;
}

const post = <T>(path: string, body: unknown): Promise<T> =>
  request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export const spaceClient = {
  entries: (path = "") =>
    request<SpaceEntriesResult>(`/api/space/entries?path=${encodeURIComponent(path)}`),
  usage: () => request<SpaceUsage>("/api/space/usage"),
  mkdir: (path: string) => post<{ ok: true }>("/api/space/mkdir", { path }),
  rename: (path: string, name: string) => post<{ ok: true }>("/api/space/rename", { path, name }),
  move: (paths: string[], toDir: string) => post<{ ok: true }>("/api/space/move", { paths, toDir }),
  remove: (paths: string[]) => post<{ ok: true }>("/api/space/delete", { paths }),

  trash: () => request<{ items: SpaceTrashItem[] }>("/api/space/trash"),
  restore: (ids: string[]) => post<{ ok: true }>("/api/space/trash/restore", { ids }),
  purge: (ids: string[]) => post<{ ok: true }>("/api/space/trash/purge", { ids }),

  shares: () => request<{ items: SpaceShareItem[] }>("/api/space/shares"),
  createShare: (path: string, ttlHours: number, password?: string) =>
    post<SpaceShareItem>("/api/space/share", { path, ttlHours, ...(password ? { password } : {}) }),
  revokeShare: (token: string) => post<{ ok: true }>("/api/space/share/revoke", { token }),

  downloadUrl: (path: string) => `/api/space/download?path=${encodeURIComponent(path)}`,
  previewUrl: (path: string) => `/api/space/preview?path=${encodeURIComponent(path)}`,

  /** DWG/DXF 图形数据（服务端调用 sidecar 解析，按文件指纹缓存）。 */
  dwg: (path: string) => request<DwgGraph>(`/api/space/dwg?path=${encodeURIComponent(path)}`),

  /** 递归搜索文件名（服务端已跳过 .trash/.uploads/.versions）。 */
  search: (q: string) =>
    request<{
      query: string;
      results: Array<{ path: string; entry: SpaceEntry }>;
      truncated: boolean;
    }>(`/api/space/search?q=${encodeURIComponent(q)}`),

  /** 历史版本列表。 */
  versions: (path: string) =>
    request<{ path: string; items: Array<{ id: string; size: number; savedAt: string }> }>(
      `/api/space/versions?path=${encodeURIComponent(path)}`,
    ),
  restoreVersion: (path: string, versionId: string) =>
    post<{ ok: true }>("/api/space/versions/restore", { path, versionId }),

  /** 批量打包下载：POST 后直接下载 zip（用表单提交避免 fetch 落内存）。 */
  downloadArchive: async (paths: string[]): Promise<void> => {
    const response = await fetch("/api/space/archive", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paths }),
    });
    if (!response.ok) {
      let message = `打包失败（${response.status}）`;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === "string") message = body.error;
      } catch {
        // 保持通用文案
      }
      throw new SpaceRequestError(message, response.status);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `space-${new Date().toISOString().slice(0, 10)}.zip`;
    anchor.click();
    URL.revokeObjectURL(url);
  },

  /**
   * 上传并保留旧版本（覆盖同名文件，把旧内容归档到版本库）。
   * 与普通 upload 区分：普通上传同名会加 (1) 后缀，从不覆盖。
   */
  uploadVersioned: async (dirPath: string, file: File, onProgress?: (p: number) => void) => {
    return new Promise<{ name: string; size: number }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/space/upload/versioned?path=${encodeURIComponent(dirPath)}`);
      xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
      xhr.setRequestHeader("content-type", "application/octet-stream");
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress)
          onProgress(Math.round((event.loaded / event.total) * 100));
      };
      xhr.onload = () => {
        if (xhr.status === 413)
          return reject(new SpaceQuotaError("空间不足，请清理回收站或删除文件"));
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            return resolve(parseUploadEntry(xhr.responseText, xhr.status, file.size));
          } catch {
            return reject(new SpaceRequestError("上传响应解析失败", xhr.status));
          }
        }
        let message = `上传失败（${xhr.status}）`;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: unknown };
          if (typeof parsed.error === "string") message = parsed.error;
        } catch {
          // 保持通用文案
        }
        reject(new SpaceRequestError(message, xhr.status));
      };
      xhr.onerror = () => reject(new SpaceRequestError("上传中断，请重试", 0));
      xhr.send(file);
    });
  },

  /**
   * 大文件分片上传（带断点续传）。
   *
   * 为什么需要：整包上传要把整个文件读进内存，图纸级文件会顶到内存峰值，
   * 且中途失败只能从头再来。分片把单次请求控制在 CHUNK_SIZE，
   * 并用 status 查询已收到的分片，重传时跳过已有分片。
   */
  uploadChunked: async (
    dirPath: string,
    file: File,
    onProgress?: (percent: number) => void,
    options?: { signal?: AbortSignal },
  ): Promise<{ name: string; size: number }> => {
    const CHUNK_SIZE = 4 * 1024 * 1024;
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
    // 分片之间检查中止：取消附件时不能再继续烧后面的分片（已收分片由服务端过期清理）
    const throwIfAborted = (): void => {
      if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    };

    /*
     * 断点续传的关键：把 uploadId 落到 localStorage，键包含「目录+文件名+大小+修改时间」。
     * 只有复用上一次的 uploadId，才能让 /upload/status 返回真实已收分片并跳过它们；
     * 每次 begin 新会话的写法只是"分片传输"，不是续传（最早那版就是这个问题）。
     * 浏览器刷新/断网重试后，同一个文件会命中同一个键并接着传。
     */
    const resumeKey = `zcode.space.upload:${dirPath}|${file.name}|${file.size}|${file.lastModified}`;
    const readStoredUploadId = (): string | null => {
      try {
        return window.localStorage.getItem(resumeKey);
      } catch {
        return null;
      }
    };
    const storeUploadId = (uploadId: string | null): void => {
      try {
        if (uploadId) window.localStorage.setItem(resumeKey, uploadId);
        else window.localStorage.removeItem(resumeKey);
      } catch {
        // 隐私模式下 localStorage 不可用：退化为本次会话内续传，不影响功能
      }
    };

    // 先尝试复用旧会话：status 404（过期/被清理）就重新 begin
    let uploadId = readStoredUploadId();
    let received: number[] = [];
    if (uploadId) {
      const status = await request<{ uploadId: string; received: number[] }>(
        `/api/space/upload/status?uploadId=${encodeURIComponent(uploadId)}`,
      ).catch(() => null);
      if (status) received = status.received;
      else {
        uploadId = null;
        storeUploadId(null);
      }
    }
    if (!uploadId) {
      const begin = await request<{ uploadId: string; received: number[] }>(
        "/api/space/upload/begin",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: dirPath, name: file.name, size: file.size, totalChunks }),
        },
      );
      uploadId = begin.uploadId;
      received = begin.received;
      storeUploadId(uploadId);
    }

    const done = new Set(received);
    if (done.size > 0) onProgress?.(Math.round((done.size / totalChunks) * 100));
    for (let index = 0; index < totalChunks; index += 1) {
      throwIfAborted();
      if (done.has(index)) continue;
      const chunk = file.slice(index * CHUNK_SIZE, Math.min(file.size, (index + 1) * CHUNK_SIZE));
      // 单片失败重试一次：弱网下丢一片就让整个大文件重来，续传的意义就没了
      let lastStatus = 0;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await fetch(
          `/api/space/upload/chunk?uploadId=${uploadId}&index=${index}`,
          {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: chunk,
          },
        );
        if (response.ok) {
          lastStatus = 0;
          break;
        }
        lastStatus = response.status;
      }
      if (lastStatus !== 0) {
        // 保留 localStorage 里的 uploadId：下次同一个文件会从这一片继续
        throw new SpaceRequestError(
          `第 ${index + 1}/${totalChunks} 片上传失败，已保留断点，重试可继续`,
          lastStatus,
        );
      }
      done.add(index);
      onProgress?.(Math.round((done.size / totalChunks) * 100));
    }
    throwIfAborted();
    const commit = await request<{ entry: { name: string; size: number } }>(
      "/api/space/upload/commit",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadId }),
      },
    );
    storeUploadId(null);
    return { name: commit.entry.name, size: commit.entry.size };
  },

  /**
   * 上传：用 XHR 而不是 fetch，只为拿到 progress 事件（大图纸几十 MB，没有进度
   * 用户会以为卡死）。文件名走 header，避免 query 里出现中文与分隔符问题。
   * signal 用于 composer 移除附件时中止 XHR（不中止的话带宽照跑、chip 却已消失）。
   */
  upload: (
    dirPath: string,
    file: File,
    onProgress?: (percent: number) => void,
    options?: { signal?: AbortSignal },
  ): Promise<{ name: string; size: number }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/space/upload?path=${encodeURIComponent(dirPath)}`);
      xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
      xhr.setRequestHeader("content-type", "application/octet-stream");
      const onAbort = () => xhr.abort();
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => options?.signal?.removeEventListener("abort", onAbort);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
      xhr.onload = () => {
        cleanup();
        if (xhr.status === 413) {
          reject(new SpaceQuotaError("空间不足，请清理回收站或删除文件"));
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(parseUploadEntry(xhr.responseText, xhr.status, file.size));
          } catch {
            reject(new SpaceRequestError("上传响应解析失败", xhr.status));
          }
          return;
        }
        let message = `上传失败（${xhr.status}）`;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: unknown };
          if (typeof parsed.error === "string") message = parsed.error;
        } catch {
          // 保持通用文案
        }
        reject(new SpaceRequestError(message, xhr.status));
      };
      xhr.onerror = () => {
        cleanup();
        reject(new SpaceRequestError("上传中断，请重试", 0));
      };
      xhr.onabort = () => {
        cleanup();
        reject(new DOMException("Aborted", "AbortError"));
      };
      xhr.send(file);
    }),
};

/** 容量百分比（0–100），用于进度条与预警配色。 */
export function usagePercent(usage: SpaceUsage | null): number {
  if (!usage || usage.quotaBytes <= 0) return 0;
  return Math.min(100, Math.round((usage.usedBytes / usage.quotaBytes) * 100));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** index;
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}
