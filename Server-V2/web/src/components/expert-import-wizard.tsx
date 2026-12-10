import { api } from "@/lib/api"
import { base, grantsForScope, type ResourceRow } from "@/lib/resources"
import { useAppToast } from "@/components/animated-toast-provider"
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type InputHTMLAttributes,
} from "react"
import { Upload04Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"

type I18nText = { zh?: string; en?: string }

type PluginManifest = {
  name?: string
  displayName?: I18nText
  profession?: I18nText
  displayDescription?: I18nText
  description?: string
  avatar?: string
  categoryId?: string
  author?: { name?: string } | string
  quickPrompts?: I18nText[]
  agents?: string[]
  agentName?: string
  expertType?: string
  teamInfo?: { leadAgent?: string; memberAgents?: string[] }
  skills?: string[]
}

type ExpertCandidate = {
  id: string
  name: string
  profession: string
  description: string
  prompt: string
  starters: string[]
  category: string
  author: string
  avatarFile: File | null
  avatarUrl: string | null
  agentCount: number
  isTeam: boolean
  skillNames: string[]
}

const relativePath = (file: File) => file.webkitRelativePath || file.name

function splitFrontmatter(text: string): {
  front: Record<string, string>
  body: string
} {
  const normalized = text.replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---\n")) {
    return { front: {}, body: normalized.trim() }
  }
  const end = normalized.indexOf("\n---\n", 4)
  if (end < 0) return { front: {}, body: normalized.trim() }
  const front: Record<string, string> = {}
  for (const line of normalized.slice(4, end).split("\n")) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (match) {
      front[match[1]] = match[2].trim().replace(/^["']|["']$/g, "")
    }
  }
  return { front, body: normalized.slice(end + 5).trim() }
}

function basename(path: string): string {
  const parts = path.split("/").filter(Boolean)
  return parts[parts.length - 1] ?? ""
}

/**
 * 专家目录导入：只接受目录（webkitdirectory）。
 *
 * 目录结构对齐 Reactor 资源收集格式：
 *   <expert>/.codebuddy-plugin/plugin.json   展示名、简介、头像、quickPrompts、agents
 *   <expert>/agents/<lead>.md                Lead Agent 人设，正文作为 expert prompt
 *   <expert>/avatars/*.png                   头像
 *   <expert>/skills/<name>/SKILL.md          随包技能，按名字匹配服务端已有技能
 *
 * Team 型目录仍只创建一个专家（用 lead agent 的人设），成员数在预览里展示。
 */
export function ExpertImportWizard({ onComplete }: { onComplete: () => void }) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const describeError = (reason: unknown) =>
    reason instanceof TypeError
      ? t("pages.experts.importNetworkError")
      : reason instanceof Error
        ? reason.message
        : String(reason)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const avatarUrls = useRef<string[]>([])
  const [scanning, setScanning] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState("")
  const [candidates, setCandidates] = useState<ExpertCandidate[]>([])
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  const clearAvatarUrls = () => {
    for (const url of avatarUrls.current) URL.revokeObjectURL(url)
    avatarUrls.current = []
  }

  useEffect(() => {
    return () => {
      for (const url of avatarUrls.current) URL.revokeObjectURL(url)
      avatarUrls.current = []
    }
  }, [])

  const handleDirectory = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ""
    if (files.length === 0) return
    setScanning(true)
    setError("")
    clearAvatarUrls()
    try {
      const marker = "/.codebuddy-plugin/plugin.json"
      const roots = new Set<string>()
      for (const file of files) {
        const path = relativePath(file)
        const index = path.indexOf(marker)
        if (index >= 0) roots.add(path.slice(0, index))
      }
      if (roots.size === 0) {
        setCandidates([])
        setSelectedIds([])
        setError(t("pages.experts.importEmpty"))
        return
      }

      const next: ExpertCandidate[] = []
      const warnings: string[] = []
      for (const root of roots) {
        const rootFiles = files.filter((file) =>
          relativePath(file).startsWith(root + "/")
        )
        const pluginFile = rootFiles.find((file) =>
          relativePath(file).endsWith(marker)
        )
        if (!pluginFile) continue
        let manifest: PluginManifest
        try {
          manifest = JSON.parse(await pluginFile.text()) as PluginManifest
        } catch {
          warnings.push(root)
          continue
        }

        const agentFiles = rootFiles.filter((file) =>
          /\/agents\/[^/]+\.md$/.test(relativePath(file))
        )
        const leadName =
          manifest.teamInfo?.leadAgent ||
          manifest.agentName ||
          basename(agentFiles[0]?.name ?? "").replace(/\.md$/, "")
        const leadFile =
          agentFiles.find(
            (file) => basename(file.name).replace(/\.md$/, "") === leadName
          ) ?? agentFiles[0]
        const leadText = leadFile ? await leadFile.text() : ""
        const { front, body } = splitFrontmatter(leadText)
        const prompt = body || leadText.trim()

        const avatarRel = manifest.avatar
        const avatarFile =
          (avatarRel
            ? rootFiles.find((file) =>
                relativePath(file).endsWith("/" + avatarRel)
              )
            : undefined) ??
          rootFiles.find((file) =>
            /\/avatars\/(expert|team)\.(png|jpe?g|webp)$/i.test(
              relativePath(file)
            )
          ) ??
          rootFiles.find((file) =>
            /\/avatars\/[^/]+\.(png|jpe?g|webp)$/i.test(relativePath(file))
          ) ??
          null
        const avatarUrl = avatarFile ? URL.createObjectURL(avatarFile) : null
        if (avatarUrl) avatarUrls.current.push(avatarUrl)

        const name =
          manifest.displayName?.zh ||
          manifest.profession?.zh ||
          manifest.name ||
          basename(root)
        const profession =
          manifest.profession?.zh || manifest.displayName?.zh || ""
        const description =
          manifest.displayDescription?.zh ||
          front.description ||
          manifest.description ||
          ""
        const starters = (manifest.quickPrompts ?? [])
          .map((item) => item.zh?.trim())
          .filter((item): item is string => Boolean(item))
        const skillNames = (manifest.skills ?? [])
          .map((path) => basename(path))
          .filter(Boolean)

        next.push({
          id: root,
          name,
          profession,
          description,
          prompt,
          starters,
          category: manifest.categoryId ?? "",
          author:
            typeof manifest.author === "string"
              ? manifest.author
              : (manifest.author?.name ?? ""),
          avatarFile,
          avatarUrl,
          agentCount: manifest.agents?.length ?? 1,
          isTeam: manifest.expertType === "team",
          skillNames,
        })
      }

      next.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      setCandidates(next)
      setSelectedIds(next.map((candidate) => candidate.id))
      if (next.length === 0) {
        setError(t("pages.experts.importEmpty"))
      } else if (warnings.length > 0) {
        setError(
          t("pages.experts.importParseFailed", { count: warnings.length })
        )
      }
    } catch (reason) {
      setError(describeError(reason))
    } finally {
      setScanning(false)
    }
  }

  const toggle = (id: string, checked: boolean) => {
    setSelectedIds((current) =>
      checked
        ? [...new Set([...current, id])]
        : current.filter((value) => value !== id)
    )
  }

  const allSelected =
    candidates.length > 0 && selectedIds.length === candidates.length

  const handleImport = async () => {
    const chosen = candidates.filter((candidate) =>
      selectedIds.includes(candidate.id)
    )
    if (chosen.length === 0) return
    setImporting(true)
    setError("")
    try {
      const skillList = await api<{ items: ResourceRow[] }>(
        base + "/skills?page=1&page_size=200"
      )
      const skillIds = new Map(
        skillList.items
          .filter((skill) => skill.enabled !== false)
          .map((skill) => [skill.name, skill.id])
      )
      let imported = 0
      const failures: string[] = []
      for (const candidate of chosen) {
        if (!candidate.prompt.trim()) {
          failures.push(candidate.name)
          continue
        }
        const metadata = {
          name: candidate.name,
          description: candidate.description,
          prompt: candidate.prompt,
          tag_ids: [],
          rule_ids: [],
          skill_ids: candidate.skillNames
            .map((name) => skillIds.get(name))
            .filter((id): id is string => Boolean(id)),
          knowledge_base_ids: [],
          connectors: [],
          grants: grantsForScope("all", {}),
          preset: {
            model_id: null,
            session_type: null,
            policy_mode: null,
            thinking_level: null,
            starters: candidate.starters,
            official: false,
            author: candidate.author || null,
            category: candidate.category || null,
            published_at: null,
          },
        }
        try {
          if (candidate.avatarFile) {
            const form = new FormData()
            form.set("metadata", JSON.stringify(metadata))
            form.set("avatar", candidate.avatarFile)
            await api(base + "/experts", { method: "POST", body: form })
          } else {
            await api(base + "/experts", {
              method: "POST",
              body: JSON.stringify(metadata),
            })
          }
          imported += 1
        } catch (reason) {
          failures.push(`${candidate.name}: ${describeError(reason)}`)
        }
      }
      if (imported > 0) {
        showToast({
          status: "success",
          title: t("pages.experts.imported", { count: imported }),
        })
        onComplete()
      }
      if (failures.length > 0) {
        showToast({
          status: "error",
          title: t("pages.experts.importFailed", { count: failures.length }),
          description: failures.slice(0, 3).join("；"),
        })
      }
    } catch (reason) {
      setError(describeError(reason))
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <DialogHeader>
        <DialogTitle>{t("pages.experts.importTitle")}</DialogTitle>
      </DialogHeader>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="expert-import-directory">
            {t("pages.experts.importDirectory")}
          </FieldLabel>
          <Input
            ref={inputRef}
            id="expert-import-directory"
            type="file"
            multiple
            className="hidden"
            {...({
              webkitdirectory: "",
            } as InputHTMLAttributes<HTMLInputElement>)}
            onChange={handleDirectory}
          />
          <Button
            type="button"
            variant="outline"
            loading={scanning}
            onClick={() => inputRef.current?.click()}
          >
            <HugeiconsIcon icon={Upload04Icon} data-icon="inline-start" />
            {t("pages.experts.selectDirectory")}
          </Button>
          <p className="text-xs text-muted-foreground">
            {t("pages.experts.importHint")}
          </p>
        </Field>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {candidates.length > 0 && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-muted-foreground">
                {t("pages.experts.importFound", { count: candidates.length })}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setSelectedIds(
                    allSelected
                      ? []
                      : candidates.map((candidate) => candidate.id)
                  )
                }
              >
                {allSelected
                  ? t("pages.experts.importClear")
                  : t("pages.experts.importSelectAll")}
              </Button>
            </div>
            <div className="max-h-80 overflow-y-auto">
              <div className="flex flex-col gap-2">
                {candidates.map((candidate) => (
                  <Item key={candidate.id} variant="outline" size="sm">
                    <ItemMedia>
                      <Checkbox
                        checked={selectedIds.includes(candidate.id)}
                        onCheckedChange={(checked) =>
                          toggle(candidate.id, checked)
                        }
                        aria-label={candidate.name}
                      />
                    </ItemMedia>
                    <ItemMedia>
                      <Avatar>
                        {candidate.avatarUrl && (
                          <AvatarImage src={candidate.avatarUrl} alt="" />
                        )}
                        <AvatarFallback>
                          {candidate.name.slice(0, 1)}
                        </AvatarFallback>
                      </Avatar>
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="truncate">
                        {candidate.name}
                        {candidate.profession && (
                          <span className="text-muted-foreground">
                            {" · "}
                            {candidate.profession}
                          </span>
                        )}
                      </ItemTitle>
                      <ItemDescription className="line-clamp-2">
                        {candidate.description || "—"}
                      </ItemDescription>
                      <span className="text-xs text-muted-foreground">
                        {candidate.isTeam
                          ? t("pages.experts.importTeam", {
                              count: candidate.agentCount,
                            })
                          : t("pages.experts.importSingle")}
                      </span>
                    </ItemContent>
                  </Item>
                ))}
              </div>
            </div>
          </div>
        )}
      </FieldGroup>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          {t("common.cancel")}
        </DialogClose>
        <Button
          type="button"
          loading={importing}
          disabled={scanning || selectedIds.length === 0}
          onClick={handleImport}
        >
          {t("pages.experts.importAction", { count: selectedIds.length })}
        </Button>
      </DialogFooter>
    </div>
  )
}
