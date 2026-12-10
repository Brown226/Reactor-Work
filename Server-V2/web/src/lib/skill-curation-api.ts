import { api } from "@/lib/api"

const ADMIN_API = "/api/admin/v1"

export type SkillCuration = {
  skillId: string
  featured: boolean
  weight: number
  autoInstall: boolean
  category: string | null
  author: string | null
  version: string | null
  icon: string | null
}

export type SkillCurationInput = Omit<SkillCuration, "skillId">

const EMPTY_CURATION: SkillCuration = {
  skillId: "",
  featured: false,
  weight: 0,
  autoInstall: false,
  category: null,
  author: null,
  version: null,
  icon: null,
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function normalize(raw: unknown): SkillCuration {
  const root = asRecord(raw)
  const source = asRecord(root.curation ?? root.data ?? root)
  return {
    skillId: typeof source.skillId === "string" ? source.skillId : "",
    featured: source.featured === true,
    weight:
      typeof source.weight === "number" && Number.isFinite(source.weight)
        ? source.weight
        : 0,
    autoInstall: source.autoInstall === true,
    category: asText(source.category),
    author: asText(source.author),
    version: asText(source.version),
    icon: asText(source.icon),
  }
}

export async function getSkillCuration(
  skillId: string
): Promise<SkillCuration> {
  const raw = await api<unknown>(
    `${ADMIN_API}/skills/${encodeURIComponent(skillId)}/curation`
  )
  return { ...EMPTY_CURATION, ...normalize(raw), skillId }
}

export async function saveSkillCuration(
  skillId: string,
  input: SkillCurationInput
): Promise<SkillCuration> {
  const raw = await api<unknown>(
    `${ADMIN_API}/skills/${encodeURIComponent(skillId)}/curation`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    }
  )
  return { ...EMPTY_CURATION, ...normalize(raw), skillId }
}

/** 上传技能图标：独立端点，立即写入 curation.icon，不需要再保存策展表单。 */
export async function uploadSkillIcon(
  skillId: string,
  icon: File
): Promise<string | null> {
  const form = new FormData()
  form.set("icon", icon)
  const raw = await api<unknown>(
    `${ADMIN_API}/skills/${encodeURIComponent(skillId)}/icon`,
    { method: "PUT", body: form }
  )
  const root = asRecord(raw)
  return asText(asRecord(root.data ?? root).icon)
}
