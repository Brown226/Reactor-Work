"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Add01Icon,
  Delete02Icon,
  PencilEdit02Icon,
  RefreshIcon,
  ServerStack01Icon,
} from "@hugeicons/core-free-icons"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api } from "@/lib/api"
import { useAppToast } from "@/components/animated-toast-provider"
import { requestErrorToast } from "@/lib/request-error-toast"

type ProviderApi = "auto" | "openai-chat" | "openai-responses" | "anthropic-messages"

export type ModelProvider = {
  id: string
  code: string
  name: string
  base_url: string
  api: ProviderApi
  headers: Record<string, string>
  direct_base_url: string
  enabled: boolean
  model_type: string
  sort: number
  api_key_set: boolean
  model_count: number
}

type Draft = {
  id: string | null
  code: string
  name: string
  baseUrl: string
  apiKey: string
  api: ProviderApi
  headers: string
  directBaseUrl: string
  enabled: boolean
}

const API_OPTIONS: Array<{ value: ProviderApi; label: string }> = [
  { value: "auto", label: "自动（按入站形态透传）" },
  { value: "openai-chat", label: "OpenAI 兼容（/chat/completions）" },
  { value: "openai-responses", label: "OpenAI Responses（/responses）" },
  { value: "anthropic-messages", label: "Anthropic Messages（/messages）" },
]

function emptyDraft(): Draft {
  return {
    id: null,
    code: "",
    name: "",
    baseUrl: "",
    apiKey: "",
    api: "openai-chat",
    headers: "{}",
    directBaseUrl: "",
    enabled: true,
  }
}

function parseHeaders(raw: string): Record<string, string> | null {
  if (raw.trim() === "") return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "string") return null
      out[key] = value
    }
    return out
  } catch {
    return null
  }
}

/**
 * 模型供应商设置：可复用的上游连接配置。
 *
 * 与「模型设置」的分工：供应商只存连接信息（地址/协议/密钥/自定义头），
 * 模型记录仍以自己的 base_url / api_key 为准，避免改供应商就静默换掉线上上游。
 */
export function ModelProviderPanel() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [providers, setProviders] = React.useState<ModelProvider[]>([])
  const [loading, setLoading] = React.useState(true)
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [testingId, setTestingId] = React.useState<string | null>(null)
  const [discovered, setDiscovered] = React.useState<{
    provider: ModelProvider
    models: string[]
  } | null>(null)

  const load = React.useCallback(async () => {
    setLoading(true)
    try {
      const result = await api<{ providers: ModelProvider[] }>("/api/admin/v1/model-providers")
      setProviders(result.providers ?? [])
    } catch (reason) {
      showToast(requestErrorToast(reason))
    } finally {
      setLoading(false)
    }
  }, [t])

  React.useEffect(() => {
    void load()
  }, [load])

  const openCreate = () => setDraft(emptyDraft())

  const openEdit = (provider: ModelProvider) => {
    setDraft({
      id: provider.id,
      code: provider.code,
      name: provider.name,
      baseUrl: provider.base_url,
      apiKey: "",
      api: provider.api,
      headers: JSON.stringify(provider.headers ?? {}, null, 2),
      directBaseUrl: provider.direct_base_url ?? "",
      enabled: provider.enabled,
    })
  }

  const save = async () => {
    if (!draft) return
    const headers = parseHeaders(draft.headers)
    if (headers === null) {
      showToast({ status: "error", title: "自定义请求头必须是字符串键值对的 JSON 对象" })
      return
    }
    setSaving(true)
    try {
      const payload = {
        code: draft.code,
        name: draft.name,
        base_url: draft.baseUrl,
        api_key: draft.apiKey,
        api: draft.api,
        headers,
        direct_base_url: draft.directBaseUrl,
        enabled: draft.enabled,
        model_type: "chat",
        sort: 0,
      }
      if (draft.id) {
        await api(`/api/admin/v1/model-providers/${draft.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        })
      } else {
        await api("/api/admin/v1/model-providers", {
          method: "POST",
          body: JSON.stringify(payload),
        })
      }
      showToast({ status: "success", title: t("resources.operationCompleted") })
      setDraft(null)
      await load()
    } catch (reason) {
      showToast(requestErrorToast(reason))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (provider: ModelProvider) => {
    if (!window.confirm(`删除供应商「${provider.name}」？已关联的模型不会被删除。`)) return
    try {
      await api(`/api/admin/v1/model-providers/${provider.id}`, { method: "DELETE" })
      await load()
    } catch (reason) {
      showToast(requestErrorToast(reason))
    }
  }

  const test = async (provider: ModelProvider) => {
    setTestingId(provider.id)
    try {
      const result = await api<{ model_count: number }>(
        `/api/admin/v1/model-providers/${provider.id}/test`,
        { method: "POST" }
      )
      showToast({
        status: "success",
        title: `连接成功，上游返回 ${result.model_count} 个模型`,
      })
    } catch (reason) {
      showToast(requestErrorToast(reason))
    } finally {
      setTestingId(null)
    }
  }

  const discover = async (provider: ModelProvider) => {
    try {
      const result = await api<{ models: string[] }>(
        `/api/admin/v1/model-providers/${provider.id}/discover`,
        { method: "POST" }
      )
      setDiscovered({ provider, models: result.models ?? [] })
    } catch (reason) {
      showToast(requestErrorToast(reason))
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          可复用的上游连接配置。模型仍以自己的地址与密钥为准，这里用于分组、预填与连通性测试。
        </p>
        <Button size="sm" onClick={openCreate}>
          <HugeiconsIcon icon={Add01Icon} data-icon="inline-start" />
          添加供应商
        </Button>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">正在加载…</p>
      ) : providers.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <HugeiconsIcon icon={ServerStack01Icon} size={28} className="text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              还没有供应商。添加一个后，可在这里做连通性测试并拉取可用模型。
            </p>
            <Button size="sm" variant="outline" onClick={openCreate}>
              添加供应商
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {providers.map((provider) => (
            <Card key={provider.id} size="sm">
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle className="truncate">{provider.name}</CardTitle>
                  <p className="truncate text-xs text-muted-foreground">{provider.base_url}</p>
                </div>
                <Badge variant={provider.enabled ? "secondary" : "outline"}>
                  {provider.enabled ? "已启用" : "已停用"}
                </Badge>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <div className="flex flex-wrap gap-1.5 text-xs">
                  <Badge variant="outline">{provider.api}</Badge>
                  <Badge variant="outline">
                    {provider.api_key_set ? "密钥已配置" : "未配置密钥"}
                  </Badge>
                  <Badge variant="outline">{provider.model_count} 个模型</Badge>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={testingId === provider.id}
                    onClick={() => void test(provider)}
                  >
                    <HugeiconsIcon icon={RefreshIcon} data-icon="inline-start" />
                    {testingId === provider.id ? "测试中…" : "测试连接"}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void discover(provider)}>
                    拉取模型
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => openEdit(provider)}>
                    <HugeiconsIcon icon={PencilEdit02Icon} data-icon="inline-start" />
                    编辑
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void remove(provider)}
                  >
                    <HugeiconsIcon icon={Delete02Icon} data-icon="inline-start" />
                    删除
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={draft !== null} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{draft?.id ? "编辑供应商" : "添加供应商"}</DialogTitle>
            <DialogDescription>
              供应商只保存连接信息；保存后可测试连通性并拉取模型。
            </DialogDescription>
          </DialogHeader>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="provider-name">名称</FieldLabel>
              <Input
                id="provider-name"
                value={draft?.name ?? ""}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, name: event.target.value } : prev))
                }
                placeholder="例如：内网 vLLM"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="provider-code">编码</FieldLabel>
              <Input
                id="provider-code"
                value={draft?.code ?? ""}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, code: event.target.value } : prev))
                }
                placeholder="留空则使用名称"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="provider-base-url">Base URL</FieldLabel>
              <Input
                id="provider-base-url"
                value={draft?.baseUrl ?? ""}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, baseUrl: event.target.value } : prev))
                }
                placeholder="https://api.example.com/v1"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="provider-api">上游协议类型</FieldLabel>
              <Select
                value={draft?.api ?? "openai-chat"}
                onValueChange={(value) =>
                  setDraft((prev) => (prev ? { ...prev, api: value as ProviderApi } : prev))
                }
              >
                <SelectTrigger id="provider-api">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {API_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="provider-api-key">API Key</FieldLabel>
              <Input
                id="provider-api-key"
                type="password"
                value={draft?.apiKey ?? ""}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, apiKey: event.target.value } : prev))
                }
                placeholder={draft?.id ? "留空表示不修改" : ""}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="provider-direct-url">客户端直连地址（可选）</FieldLabel>
              <Input
                id="provider-direct-url"
                value={draft?.directBaseUrl ?? ""}
                onChange={(event) =>
                  setDraft((prev) =>
                    prev ? { ...prev, directBaseUrl: event.target.value } : prev
                  )
                }
                placeholder="留空表示统一经网关转发"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="provider-headers">自定义请求头（JSON）</FieldLabel>
              <Textarea
                id="provider-headers"
                rows={3}
                value={draft?.headers ?? "{}"}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, headers: event.target.value } : prev))
                }
                placeholder='{"X-Tenant": "demo"}'
              />
            </Field>
            <div className="flex items-center justify-between">
              <FieldLabel htmlFor="provider-enabled">启用</FieldLabel>
              <Switch
                id="provider-enabled"
                checked={draft?.enabled ?? true}
                onCheckedChange={(checked) =>
                  setDraft((prev) => (prev ? { ...prev, enabled: checked } : prev))
                }
              />
            </div>
          </FieldGroup>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>
              取消
            </Button>
            <Button disabled={saving} onClick={() => void save()}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={discovered !== null} onOpenChange={(open) => !open && setDiscovered(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>上游可用模型</DialogTitle>
            <DialogDescription>
              {discovered?.provider.name} 返回 {discovered?.models.length ?? 0} 个模型。
              如需接入，请在「模型设置」中添加。
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-72 overflow-auto rounded-md border border-border p-3 text-sm">
            {(discovered?.models ?? []).length === 0 ? (
              <p className="text-muted-foreground">上游没有返回模型。</p>
            ) : (
              <ul className="space-y-1">
                {discovered?.models.map((model) => (
                  <li key={model} className="font-mono text-xs">
                    {model}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiscovered(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
