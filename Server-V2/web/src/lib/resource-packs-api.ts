import { ApiError, api } from "@/lib/api"

const ADMIN_API = "/api/admin/v1/resource-packs"

/** 与后端 adminPack 一一对应的管理面字段（id 是自增数字，其余可空字段由后端下发 null）。 */
export type ResourcePack = {
  id: number
  version: string
  platform: string
  /** 组件标识（docs / office / dwg）；历史包为空串。 */
  component: string
  displayName: string | null
  description: string | null
  notes: string | null
  fileName: string | null
  sizeBytes: number | null
  sha256: string | null
  published: boolean
  publishedAt: string | null
  hasArtifact: boolean
  downloadPath: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export type ResourcePackPage = {
  items: ResourcePack[]
  total: number
  page: number
  pageSize: number
}

export async function listResourcePacks(
  page: number,
  pageSize: number,
  signal?: AbortSignal
): Promise<ResourcePackPage> {
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  })
  return api<ResourcePackPage>(`${ADMIN_API}?${query}`, { signal })
}

/** 先登记元数据，拿到 id 后再 PUT 文件。 */
export async function createResourcePack(
  version: string,
  platform: string
): Promise<ResourcePack> {
  const { pack } = await api<{ pack: ResourcePack }>(ADMIN_API, {
    method: "POST",
    body: JSON.stringify({ version, platform }),
  })
  return pack
}

/**
 * PUT 原始 ZIP 字节。用 XHR 而不是 api()，因为只有它提供 upload.onprogress。
 * shortcut: 上传不可取消；需要中断时刷新页面，之后补 AbortSignal 接入。
 */
export function uploadResourcePackFile(
  id: number,
  file: File,
  onProgress: (percent: number) => void
): Promise<ResourcePack> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", `${ADMIN_API}/${encodeURIComponent(id)}/file`)
    xhr.withCredentials = true
    xhr.setRequestHeader("Content-Type", "application/octet-stream")
    xhr.setRequestHeader("X-File-Name", file.name)
    xhr.upload.onprogress = (event) =>
      onProgress(
        event.lengthComputable && file.size
          ? Math.min(100, Math.round((event.loaded / file.size) * 100))
          : 0
      )
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve((JSON.parse(xhr.responseText) as { pack: ResourcePack }).pack)
        } catch {
          reject(new Error("上传已完成，但响应无法解析"))
        }
        return
      }
      let message = "上传失败，请重试"
      try {
        message =
          (JSON.parse(xhr.responseText) as { error?: { message?: string } })
            ?.error?.message ?? message
      } catch {
        // 非 JSON 响应（代理错误页等）保留默认提示。
      }
      reject(new ApiError(xhr.status, message))
    }
    xhr.onerror = () => reject(new Error("网络中断，请重试"))
    xhr.send(file)
  })
}

export async function updateResourcePack(
  id: number,
  published: boolean
): Promise<void> {
  await api(`${ADMIN_API}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ published }),
  })
}

export async function deleteResourcePack(id: number): Promise<void> {
  await api(`${ADMIN_API}/${encodeURIComponent(id)}`, { method: "DELETE" })
}
