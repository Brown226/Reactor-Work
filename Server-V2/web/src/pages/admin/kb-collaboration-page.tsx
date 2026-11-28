import { useEffect, useMemo, useState, type FormEvent } from "react"
import { RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoading } from "@/components/table-loading"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  listKbApplications,
  listPublicationReviews,
  reviewKbApplication,
  reviewPublication,
  type KbJoinApplication,
  type KbPublication,
} from "@/lib/reactor-kb-collab-api"

type PendingDecision =
  | { kind: "publication"; item: KbPublication; approve: boolean }
  | { kind: "application"; item: KbJoinApplication; approve: boolean }

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function KbCollaborationPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const formatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    [locale]
  )
  const [publications, setPublications] = useState<KbPublication[]>([])
  const [applications, setApplications] = useState<KbJoinApplication[]>([])
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [decision, setDecision] = useState<PendingDecision | null>(null)
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      listPublicationReviews(),
      listKbApplications({ status: "pending", page: 1, pageSize: 100 }),
    ])
      .then(([publicationResult, applicationResult]) => {
        if (cancelled) return
        setPublications(publicationResult.items)
        setApplications(applicationResult.items)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          showToast({ status: "error", title: messageOf(error) })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [revision, showToast])

  const reload = () => {
    setLoading(true)
    setRevision((value) => value + 1)
  }

  const openDecision = (next: PendingDecision) => {
    setReason("")
    setDecision(next)
  }

  const submitDecision = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!decision) return
    setSaving(true)
    try {
      if (decision.kind === "publication") {
        await reviewPublication(
          decision.item.kb_id,
          decision.approve,
          reason.trim()
        )
      } else {
        await reviewKbApplication(
          decision.item.id,
          decision.approve,
          reason.trim()
        )
      }
      showToast({
        status: "success",
        title: decision.approve
          ? t("pages.kbCollab.approved")
          : t("pages.kbCollab.rejected"),
      })
      setDecision(null)
      reload()
    } catch (error) {
      showToast({ status: "error", title: messageOf(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4 p-4 pt-px">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t("pages.kbCollab.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("pages.kbCollab.description")}
          </p>
        </div>
        <Button variant="outline" onClick={reload}>
          <HugeiconsIcon icon={RefreshIcon} data-icon="inline-start" />
          {t("pages.kbCollab.refresh")}
        </Button>
      </div>

      <Tabs defaultValue="publications" className="min-h-0 flex-1">
        <TabsList>
          <TabsTrigger value="publications">
            {t("pages.kbCollab.publicationTab", {
              count: publications.length,
            })}
          </TabsTrigger>
          <TabsTrigger value="applications">
            {t("pages.kbCollab.applicationTab", {
              count: applications.length,
            })}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="publications" className="min-h-0">
          <Card>
            <CardHeader>
              <CardTitle>{t("pages.kbCollab.publicationTitle")}</CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <TableLoading />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("pages.kbCollab.kb")}</TableHead>
                      <TableHead>{t("pages.kbCollab.owner")}</TableHead>
                      <TableHead>{t("pages.kbCollab.action")}</TableHead>
                      <TableHead>{t("pages.kbCollab.submittedAt")}</TableHead>
                      <TableHead className="text-end">
                        {t("pages.kbCollab.actions")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {publications.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="h-24 text-center">
                          {t("pages.kbCollab.onlyKnowledgeBases")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      publications.map((item) => (
                        <TableRow key={item.kb_id}>
                          <TableCell>
                            <div>{item.kb_name || item.kb_id}</div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {item.kb_id}
                            </div>
                          </TableCell>
                          <TableCell>
                            {item.owner?.name || item.owner?.email || "—"}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">
                              {item.pending_action === "unpublish"
                                ? t("pages.kbCollab.unpublish")
                                : t("pages.kbCollab.publish")}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            {item.submitted_at
                              ? formatter.format(new Date(item.submitted_at))
                              : "—"}
                          </TableCell>
                          <TableCell className="text-end">
                            <div className="flex justify-end gap-2">
                              <Button
                                size="sm"
                                onClick={() =>
                                  openDecision({
                                    kind: "publication",
                                    item,
                                    approve: true,
                                  })
                                }
                              >
                                {t("pages.kbCollab.approve")}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  openDecision({
                                    kind: "publication",
                                    item,
                                    approve: false,
                                  })
                                }
                              >
                                {t("pages.kbCollab.reject")}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="applications" className="min-h-0">
          <Card>
            <CardHeader>
              <CardTitle>{t("pages.kbCollab.applicationTitle")}</CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <TableLoading />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("pages.kbCollab.user")}</TableHead>
                      <TableHead>{t("pages.kbCollab.kb")}</TableHead>
                      <TableHead>{t("pages.kbCollab.reason")}</TableHead>
                      <TableHead>{t("pages.kbCollab.createdAt")}</TableHead>
                      <TableHead className="text-end">
                        {t("pages.kbCollab.actions")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {applications.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="h-24 text-center">
                          {t("pages.kbCollab.noData")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      applications.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell>
                            <div>{item.user_name}</div>
                            <div className="text-xs text-muted-foreground">
                              {item.user_email}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div>{item.kb_name}</div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {item.kb_id}
                            </div>
                          </TableCell>
                          <TableCell className="max-w-80 truncate">
                            {item.reason || "—"}
                          </TableCell>
                          <TableCell>
                            {formatter.format(new Date(item.created_at))}
                          </TableCell>
                          <TableCell className="text-end">
                            <div className="flex justify-end gap-2">
                              <Button
                                size="sm"
                                onClick={() =>
                                  openDecision({
                                    kind: "application",
                                    item,
                                    approve: true,
                                  })
                                }
                              >
                                {t("pages.kbCollab.approve")}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  openDecision({
                                    kind: "application",
                                    item,
                                    approve: false,
                                  })
                                }
                              >
                                {t("pages.kbCollab.reject")}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {decision && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !saving) setDecision(null)
          }}
        >
          <DialogContent showCloseButton={!saving}>
            <DialogHeader>
              <DialogTitle>
                {decision.approve
                  ? t("pages.kbCollab.confirmApprove")
                  : t("pages.kbCollab.confirmReject")}
              </DialogTitle>
            </DialogHeader>
            <form className="space-y-4" onSubmit={(event) => void submitDecision(event)}>
              <Textarea
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={300}
                placeholder={t("pages.kbCollab.reasonPlaceholder")}
              />
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setDecision(null)}
                >
                  {t("common.cancel")}
                </Button>
                <Button type="submit" loading={saving}>
                  {decision.approve
                    ? t("pages.kbCollab.approve")
                    : t("pages.kbCollab.reject")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}
