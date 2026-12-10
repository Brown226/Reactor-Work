import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import type { SkillTag } from "@/lib/skill-tags"

/**
 * 资源列表顶部的分类筛选栏。
 *
 * 标签按资源类型分组，页面只传自己那一类；「全部」用空串表示不筛选。
 */
export function TagFilterBar({
  tags,
  value,
  onChange,
  disabled = false,
}: {
  tags: SkillTag[]
  value: string
  onChange: (tagId: string) => void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  if (tags.length === 0) return null
  const items = [{ id: "", name: t("pages.skills.allTags") }, ...tags]
  return (
    <div className="flex flex-wrap items-center gap-2">
      {items.map((tag) => {
        const active = value === tag.id
        return (
          <Button
            aria-pressed={active}
            disabled={disabled}
            key={tag.id || "all"}
            size="xs"
            type="button"
            variant={active ? "default" : "outline"}
            onClick={() => onChange(tag.id)}
          >
            {tag.name}
          </Button>
        )
      })}
    </div>
  )
}
