import { useContext } from "react"

import { SkillTagsContext, type TagKind } from "@/lib/skill-tags"

export function useSkillTags() {
  const context = useContext(SkillTagsContext)

  if (!context) {
    throw new Error("useSkillTags must be used within SkillTagsProvider")
  }

  return context
}

/** 取某一分组下的标签：一个标签只属于一类，各页面只应看到自己那类。 */
export function useTagsOfKind(kind: TagKind) {
  const { tags } = useSkillTags()

  return tags.filter((tag) => tag.kind === kind)
}
