import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeft01Icon, Delete02Icon, MessageAdd01Icon, SentIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { useNavigate, useParams } from "react-router-dom"

import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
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
import { base } from "@/lib/resources"
import { formatTokens } from "@/lib/token-format"

type Conversation = {
  id: string
  kb_id: string
  title: string
  created_at: string
  updated_at: string
}

type Message = {
  id: string
  role: "user" | "assistant"
  content: string
  created_at: string
  input_tokens?: number | null
  output_tokens?: number | null
}

type AskResult = {
  conversation: Conversation
  messages: Message[]
  answer: Message
  sources: Array<Record<string, unknown>>
  degraded: boolean
  warnings?: string[]
}

type KbSummary = { id: string; name: string }
type ChatModel = { id: string; display_name: string; kind: string }

export default function KbChatPage() {
  const { kbId = "" } = useParams()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { showToast } = useAppToast()
  const [kb, setKb] = useState<KbSummary | null>(null)
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeID, setActiveID] = useState("")
  const [messages, setMessages] = useState<Message[]>([])
  const [question, setQuestion] = useState("")
  const [models, setModels] = useState<ChatModel[]>([])
  const [modelID, setModelID] = useState("")
  const [asking, setAsking] = useState(false)
  const [loading, setLoading] = useState(true)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      api<KbSummary>(`${base}/kb/${kbId}`, { signal: controller.signal }),
      api<{ items: Conversation[] }>(`${base}/kb/${kbId}/conversations`, { signal: controller.signal }),
      api<{ models?: ChatModel[]; items?: ChatModel[] }>(`${base}/models?ownership_type=system&limit=100`, { signal: controller.signal }),
    ])
      .then(([item, list, catalog]) => {
        if (controller.signal.aborted) return
        setKb(item)
        setConversations(list.items ?? [])
        setActiveID(list.items?.[0]?.id ?? "")
        const textModels = (catalog.models ?? catalog.items ?? []).filter((entry) => entry.kind === "text")
        setModels(textModels)
        setModelID(textModels[0]?.id ?? "")
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          showToast({ status: "error", title: reason instanceof Error ? reason.message : String(reason) })
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [kbId, showToast])

  useEffect(() => {
    if (!activeID) return
    const controller = new AbortController()
    api<{ messages: Message[] }>(`${base}/kb/${kbId}/conversations/${activeID}`, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setMessages(result.messages ?? [])
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          showToast({ status: "error", title: reason instanceof Error ? reason.message : String(reason) })
        }
      })
    return () => controller.abort()
  }, [activeID, kbId, showToast])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" })
  }, [messages, asking])

  const sortedConversations = useMemo(
    () => [...conversations].sort((left, right) => right.updated_at.localeCompare(left.updated_at)),
    [conversations]
  )

  const ask = async () => {
    const value = question.trim()
    if (!value || asking) return
    setAsking(true)
    try {
      const result = await api<AskResult>(`${base}/kb/${kbId}/conversations/ask`, {
        method: "POST",
        body: JSON.stringify({
          question: value,
          conversation_id: activeID || undefined,
          model_id: modelID || undefined,
        }),
      })
      setQuestion("")
      setActiveID(result.conversation.id)
      setMessages(result.messages ?? [])
      setConversations((current) => {
        const rest = current.filter((item) => item.id !== result.conversation.id)
        return [result.conversation, ...rest]
      })
      if (result.degraded) {
        showToast({ status: "info", title: t("pages.knowledgeBases.chatDegraded") })
      }
    } catch (reason) {
      showToast({ status: "error", title: reason instanceof Error ? reason.message : String(reason) })
    } finally {
      setAsking(false)
    }
  }

  const removeConversation = async (id: string) => {
    try {
      await api<void>(`${base}/kb/${kbId}/conversations/${id}`, { method: "DELETE" })
      setConversations((current) => current.filter((item) => item.id !== id))
      if (activeID === id) {
        setActiveID("")
        setMessages([])
      }
    } catch (reason) {
      showToast({ status: "error", title: reason instanceof Error ? reason.message : String(reason) })
    }
  }

  return (
    <section className="flex h-[calc(100vh-4rem)] min-h-0 flex-none flex-col gap-4 p-4 pt-0 md:h-[calc(100vh-5rem)]">
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t("pages.knowledgeBases.backToList")} onClick={() => navigate(-1)}>
          <HugeiconsIcon icon={ArrowLeft01Icon} />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">
          {t("pages.knowledgeBases.chatTitle", { name: kb?.name ?? "" })}
        </h1>
        <Select
          value={modelID}
          onValueChange={(value) => setModelID(value ?? "")}
          items={models.map((item) => ({ value: item.id, label: item.display_name }))}
        >
          <SelectTrigger className="w-56" aria-label={t("pages.knowledgeBases.chatModel")}>
            <SelectValue placeholder={t("pages.knowledgeBases.chatModel")} />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {models.map((item) => (
                <SelectItem key={item.id} value={item.id}>{item.display_name}</SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setActiveID("")
            setMessages([])
            setQuestion("")
          }}
        >
          <HugeiconsIcon icon={MessageAdd01Icon} data-icon="inline-start" />
          {t("pages.knowledgeBases.newConversation")}
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-[16rem_minmax(0,1fr)]">
        <Card className="min-h-0">
          <CardHeader>
            <CardTitle className="text-sm">{t("pages.knowledgeBases.conversations")}</CardTitle>
          </CardHeader>
          <CardContent className="min-h-0 flex-1 overflow-y-auto p-0">
            {loading ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">{t("resources.loading")}</p>
            ) : sortedConversations.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">{t("pages.knowledgeBases.noConversations")}</p>
            ) : (
              <ul className="flex flex-col">
                {sortedConversations.map((item) => (
                  <li key={item.id} className="group flex items-center gap-1 border-b last:border-b-0">
                    <button
                      type="button"
                      className={`min-w-0 flex-1 truncate px-4 py-2.5 text-start text-sm hover:bg-muted/50 ${activeID === item.id ? "bg-muted/70 font-medium" : ""}`}
                      onClick={() => setActiveID(item.id)}
                      title={item.title}
                    >
                      {item.title}
                    </button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="me-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      aria-label={t("pages.knowledgeBases.deleteConversation")}
                      onClick={() => void removeConversation(item.id)}
                    >
                      <HugeiconsIcon icon={Delete02Icon} />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card className="min-h-0">
          <CardContent className="flex min-h-0 flex-1 flex-col gap-3 p-0">
            <ScrollArea className="min-h-0 flex-1 px-4 py-3">
              {messages.length === 0 && !asking ? (
                <p className="py-10 text-center text-sm text-muted-foreground">{t("pages.knowledgeBases.chatEmpty")}</p>
              ) : (
                <ol className="flex flex-col gap-3">
                  {messages.map((message) => (
                    <li
                      key={message.id}
                      className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${message.role === "user" ? "self-end bg-primary text-primary-foreground" : "self-start bg-muted"}`}
                    >
                      {message.content}
                      {message.role === "assistant" && (message.input_tokens || message.output_tokens) ? (
                        <span className="mt-1 block text-[11px] opacity-70">
                          {t("pages.knowledgeBases.chatTokens", {
                            input: formatTokens(message.input_tokens ?? 0),
                            output: formatTokens(message.output_tokens ?? 0),
                          })}
                        </span>
                      ) : null}
                    </li>
                  ))}
                  {asking ? (
                    <li className="self-start">
                      <Badge variant="secondary">{t("pages.knowledgeBases.chatThinking")}</Badge>
                    </li>
                  ) : null}
                </ol>
              )}
              <div ref={endRef} />
            </ScrollArea>
            <form
              className="flex items-end gap-2 border-t p-3"
              onSubmit={(event) => {
                event.preventDefault()
                void ask()
              }}
            >
              <Textarea
                className="min-h-10 flex-1 resize-none"
                rows={2}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder={t("pages.knowledgeBases.chatPlaceholder")}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault()
                    void ask()
                  }
                }}
                disabled={asking}
              />
              <Button type="submit" disabled={!question.trim()} loading={asking}>
                <HugeiconsIcon icon={SentIcon} data-icon="inline-start" />
                {t("pages.knowledgeBases.chatSend")}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </section>
  )
}
