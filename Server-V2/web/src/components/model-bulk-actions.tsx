import { useState, type FormEvent } from "react"

import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { FileInput } from "@/components/ui/file-input"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { api } from "@/lib/api"

export type ModelBatchItem = {
  index: number
  id?: string
  model_id?: string
  protocol?: string
  base_url?: string
  status: "created" | "updated" | "skipped" | "error"
  error?: string
}

export type ModelBatchResult = {
  total: number
  created: number
  updated: number
  skipped: number
  failed: number
  items: ModelBatchItem[]
}

const MAX_IMPORT_BYTES = 2 * 1024 * 1024
const MAX_IMPORT_ITEMS = 500

const ENABLED_OPTIONS = [
  { value: "keep", label: "不修改" },
  { value: "enable", label: "启用" },
  { value: "disable", label: "禁用" },
]
const SWITCH_OPTIONS = [
  { value: "keep", label: "不修改" },
  { value: "true", label: "是" },
  { value: "false", label: "否" },
]

function parseImportModels(text: string): unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error("JSON 格式无效")
  }
  const models = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { models?: unknown }).models)
      ? ((parsed as { models: unknown[] }).models ?? [])
      : null
  if (!models) {
    throw new Error("JSON 必须是模型数组，或包含 models 数组")
  }
  if (models.length === 0) {
    throw new Error("至少需要一条模型")
  }
  if (models.length > MAX_IMPORT_ITEMS) {
    throw new Error(`一次最多导入 ${MAX_IMPORT_ITEMS} 个模型`)
  }
  if (
    models.some(
      (item) => !item || typeof item !== "object" || Array.isArray(item)
    )
  ) {
    throw new Error("每条模型必须是 JSON 对象")
  }
  return models
}

function statusMeta(status: ModelBatchItem["status"]) {
  switch (status) {
    case "created":
      return { label: "新增", variant: "default" as const }
    case "updated":
      return { label: "更新", variant: "secondary" as const }
    case "skipped":
      return { label: "跳过", variant: "outline" as const }
    default:
      return { label: "失败", variant: "destructive" as const }
  }
}

export function ModelBatchResultList({ result }: { result: ModelBatchResult }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-sm text-muted-foreground" role="status">
        新增 {result.created} · 更新 {result.updated} · 跳过 {result.skipped} ·
        失败 {result.failed}
      </p>
      <ScrollArea className="max-h-[min(28rem,55vh)] pe-3">
        <div className="flex flex-col gap-2">
          {result.items.map((item) => {
            const meta = statusMeta(item.status)
            return (
              <div
                className="min-w-0 rounded-md border bg-card px-3 py-2"
                key={`${item.index}-${item.id ?? item.model_id ?? ""}`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                  <span
                    className="min-w-0 truncate font-medium"
                    title={item.model_id || item.id}
                  >
                    {item.model_id || item.id || `第 ${item.index + 1} 条`}
                  </span>
                  <span className="ms-auto hidden min-w-0 truncate text-xs text-muted-foreground sm:block">
                    {[item.protocol, item.base_url].filter(Boolean).join(" · ")}
                  </span>
                </div>
                {item.error ? (
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-destructive">
                    {item.error}
                  </p>
                ) : null}
              </div>
            )
          })}
        </div>
      </ScrollArea>
    </div>
  )
}

export function ModelBatchResultDialog({
  open,
  onOpenChange,
  title,
  result,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  result: ModelBatchResult | null
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {result ? (
          <ModelBatchResultList result={result} />
        ) : (
          <p className="text-sm text-muted-foreground">暂无结果</p>
        )}
        <DialogFooter>
          <Button type="button" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ModelBulkImportDialog({
  open,
  onOpenChange,
  onResult,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onResult: (result: ModelBatchResult) => void
}) {
  const { showToast } = useAppToast()
  const [json, setJson] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)

  const reset = () => {
    setJson("")
    setFile(null)
    setError("")
  }
  const changeOpen = (next: boolean) => {
    if (pending) return
    if (!next) reset()
    onOpenChange(next)
  }
  const changeFile = async (next: File | null) => {
    setFile(next)
    if (!next) return
    if (next.size > MAX_IMPORT_BYTES) {
      setError("文件不能超过 2 MiB")
      return
    }
    try {
      setJson(await next.text())
      setError("")
    } catch {
      setError("读取文件失败")
    }
  }
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    let models: unknown[]
    try {
      models = parseImportModels(json)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "JSON 格式无效")
      return
    }
    setError("")
    setPending(true)
    try {
      const result = await api<ModelBatchResult>("/api/admin/v1/models/import", {
        method: "POST",
        body: JSON.stringify({ models }),
      })
      setPending(false)
      reset()
      onOpenChange(false)
      onResult(result)
    } catch (reason) {
      const message =
        reason instanceof Error ? reason.message : "批量导入失败"
      setError(message)
      showToast({
        status: "error",
        title: message,
      })
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl"
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>批量导入模型</DialogTitle>
        </DialogHeader>
        <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
          <FileInput
            accept=".json,application/json"
            chooseLabel="选择 JSON 文件"
            file={file}
            onChange={(next) => void changeFile(next)}
          />
          <Field>
            <FieldLabel htmlFor="model-import-json">JSON 内容</FieldLabel>
            <Textarea
              id="model-import-json"
              className="max-h-72 min-h-56 overflow-auto font-mono text-xs"
              value={json}
              onChange={(event) => setJson(event.target.value)}
              placeholder={'[{"model_id":"gpt-4.1","display_name":"GPT-4.1","protocol":"openai_responses","base_url":"https://api.example.com/v1","api_key":"...","advanced_config":{"context_window_tokens":128000,"max_output_tokens":16384},"authorization":{"all_users":true}}]'}
              disabled={pending}
              spellCheck={false}
            />
            <FieldDescription>
              最多 500 条、2 MiB。支持数组或 {"{models:[...]}"}；按
              model_id + protocol + base_url 幂等，相同内容会跳过，已有模型的启停状态不会被导入改变。
            </FieldDescription>
          </Field>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => changeOpen(false)}
            >
              取消
            </Button>
            <Button type="submit" loading={pending}>
              开始导入
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function positiveNumber(value: string, label: string): number | undefined {
  if (!value.trim()) return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label}必须大于 0`)
  }
  return parsed
}

function positiveInteger(value: string, label: string): number | undefined {
  const parsed = positiveNumber(value, label)
  if (parsed === undefined) return undefined
  if (!Number.isInteger(parsed)) {
    throw new Error(`${label}必须是整数`)
  }
  return parsed
}

export function ModelBulkPatchDialog({
  open,
  onOpenChange,
  ids,
  onResult,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  ids: readonly string[]
  onResult: (result: ModelBatchResult) => void
}) {
  const { showToast } = useAppToast()
  const [displayName, setDisplayName] = useState("")
  const [enabled, setEnabled] = useState("keep")
  const [contextWindow, setContextWindow] = useState("")
  const [maxOutput, setMaxOutput] = useState("")
  const [supportsVision, setSupportsVision] = useState("keep")
  const [supportsReasoning, setSupportsReasoning] = useState("keep")
  const [multiplier, setMultiplier] = useState("")
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)

  const reset = () => {
    setDisplayName("")
    setEnabled("keep")
    setContextWindow("")
    setMaxOutput("")
    setSupportsVision("keep")
    setSupportsReasoning("keep")
    setMultiplier("")
    setError("")
  }
  const changeOpen = (next: boolean) => {
    if (pending) return
    if (!next) reset()
    onOpenChange(next)
  }
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (ids.length === 0) {
      setError("请先选择模型")
      return
    }
    try {
      const patch: Record<string, unknown> = { ids: [...ids] }
      if (displayName.trim()) patch.display_name = displayName.trim()
      if (enabled !== "keep") patch.enabled = enabled === "enable"
      const advanced: Record<string, number | boolean> = {}
      const context = positiveInteger(contextWindow, "上下文窗口")
      if (context !== undefined) advanced.context_window_tokens = context
      const output = positiveInteger(maxOutput, "最大输出 Token")
      if (output !== undefined) advanced.max_output_tokens = output
      if (supportsVision !== "keep") {
        advanced.supports_vision = supportsVision === "true"
      }
      if (supportsReasoning !== "keep") {
        advanced.supports_reasoning = supportsReasoning === "true"
      }
      if (Object.keys(advanced).length > 0) patch.advanced_config = advanced
      const creditMultiplier = positiveNumber(multiplier, "积分倍率")
      if (creditMultiplier !== undefined) {
        patch.credit_multiplier = creditMultiplier
      }
      if (Object.keys(patch).length === 1) {
        throw new Error("至少填写一个要修改的字段")
      }
      setError("")
      setPending(true)
      const result = await api<ModelBatchResult>("/api/admin/v1/models/bulk", {
        method: "PATCH",
        body: JSON.stringify(patch),
      })
      onResult(result)
      setPending(false)
      reset()
      onOpenChange(false)
    } catch (reason) {
      const message =
        reason instanceof Error ? reason.message : "批量修改失败"
      setError(message)
      if (ids.length === 0) {
        showToast({ status: "error", title: message })
      }
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="sm:max-w-xl" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>批量修改模型</DialogTitle>
        </DialogHeader>
        <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
          <p className="text-sm text-muted-foreground">
            已选择 {ids.length} 个模型；留空或选择“不修改”的字段保持原值。
          </p>
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="bulk-model-display-name">
                显示名称
              </FieldLabel>
              <Input
                id="bulk-model-display-name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="留空不修改"
                disabled={pending}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="bulk-model-enabled">启用状态</FieldLabel>
              <Select
                items={ENABLED_OPTIONS}
                value={enabled}
                onValueChange={(value) => {
                  if (value !== null) setEnabled(value)
                }}
              >
                <SelectTrigger id="bulk-model-enabled" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {ENABLED_OPTIONS.map((option) => (
                      <SelectItem
                        key={option.value}
                        value={option.value}
                        label={option.label}
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="bulk-model-context">
                上下文窗口 Token
              </FieldLabel>
              <Input
                id="bulk-model-context"
                type="number"
                min={1}
                value={contextWindow}
                onChange={(event) => setContextWindow(event.target.value)}
                placeholder="留空不修改"
                disabled={pending}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="bulk-model-max-output">
                最大输出 Token
              </FieldLabel>
              <Input
                id="bulk-model-max-output"
                type="number"
                min={1}
                value={maxOutput}
                onChange={(event) => setMaxOutput(event.target.value)}
                placeholder="留空不修改"
                disabled={pending}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="bulk-model-vision">视觉能力</FieldLabel>
              <Select
                items={SWITCH_OPTIONS}
                value={supportsVision}
                onValueChange={(value) => {
                  if (value !== null) setSupportsVision(value)
                }}
              >
                <SelectTrigger id="bulk-model-vision" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {SWITCH_OPTIONS.map((option) => (
                      <SelectItem
                        key={option.value}
                        value={option.value}
                        label={option.label}
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="bulk-model-reasoning">推理能力</FieldLabel>
              <Select
                items={SWITCH_OPTIONS}
                value={supportsReasoning}
                onValueChange={(value) => {
                  if (value !== null) setSupportsReasoning(value)
                }}
              >
                <SelectTrigger id="bulk-model-reasoning" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {SWITCH_OPTIONS.map((option) => (
                      <SelectItem
                        key={option.value}
                        value={option.value}
                        label={option.label}
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="bulk-model-multiplier">积分倍率</FieldLabel>
              <Input
                id="bulk-model-multiplier"
                type="number"
                min={0.01}
                step="0.01"
                value={multiplier}
                onChange={(event) => setMultiplier(event.target.value)}
                placeholder="留空不修改"
                disabled={pending}
              />
            </Field>
          </FieldGroup>
          <FieldDescription>
            上下文和输出 Token、视觉/推理能力仅适用于文本模型；其他类型会由服务端逐条校验并返回错误。
          </FieldDescription>
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => changeOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              loading={pending}
              disabled={ids.length === 0}
            >
              保存修改
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
