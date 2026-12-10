import { createContext } from "react"

/** 标签分组：一个标签只属于一类，与资源类型一一对应。 */
export type TagKind = "skill" | "expert" | "plugin" | "kb"

export const TAG_KINDS: TagKind[] = ["skill", "expert", "plugin", "kb"]

export type SkillTag = {
  id: string
  name: string
  kind: TagKind
}

export type SkillTagMutationResult = "saved" | "conflict" | "failed"

export type SkillTagsContextValue = {
  tags: SkillTag[]
  addTag: (name: string, kind: TagKind) => Promise<SkillTagMutationResult>
  renameTag: (
    id: string,
    name: string,
    kind: TagKind
  ) => Promise<SkillTagMutationResult>
  deleteTag: (id: string) => Promise<boolean>
}

export const SkillTagsContext = createContext<SkillTagsContextValue | null>(
  null
)
