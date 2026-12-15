import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  analyticsApi,
  type AnalyticsDatasetDetail,
  type AnalyticsDatasetReview,
  type AnalyticsDatasetVersion,
  type AnalyticsDriftReport,
} from "@/lib/analytics-api"

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  detail: AnalyticsDatasetDetail
  onChanged: () => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function AnalyticsReleaseDialog({
  open,
  onOpenChange,
  detail,
  onChanged,
}: Props) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const datasetId = detail.dataset.id
  const [review, setReview] = useState<AnalyticsDatasetReview | null>(null)
  const [versions, setVersions] = useState<AnalyticsDatasetVersion[]>([])
  const [drift, setDrift] = useState<AnalyticsDriftReport | null>(null)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setDrift(null)
      setNote("")
    }
    onOpenChange(next)
  }

  const refresh = async () => {
    const [nextReview, nextVersions] = await Promise.all([
      analyticsApi.getDatasetReview(datasetId),
      analyticsApi.listDatasetVersions(datasetId),
    ])
    setReview(nextReview)
    setVersions(nextVersions)
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    Promise.all([
      analyticsApi.getDatasetReview(datasetId),
      analyticsApi.listDatasetVersions(datasetId),
    ])
      .then(([nextReview, nextVersions]) => {
        if (cancelled) return
        setReview(nextReview)
        setVersions(nextVersions)
      })
      .catch((reason) => {
        if (!cancelled) showToast({ status: "error", title: messageOf(reason) })
      })
    return () => {
      cancelled = true
    }
  }, [open, datasetId, showToast])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
      await refresh()
      onChanged()
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const checkDrift = async () => {
    setBusy(true)
    try {
      setDrift(await analyticsApi.checkDatasetDrift(datasetId))
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const status = review?.status ?? detail.dataset.status
  const statusLabel =
    status === "published"
      ? t("pages.analytics.published")
      : status === "pending"
        ? t("pages.analytics.statusPending")
        : t("pages.analytics.draft")
  const driftIssues = drift
    ? drift.missingInDatabase.length +
      drift.missingInModel.length +
      drift.typeMismatch.length
    : 0

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t("pages.analytics.releaseTitle")} ·{" "}
            {detail.dataset.label || detail.dataset.table}
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={status === "published" ? "default" : "outline"}>
              {statusLabel}
            </Badge>
            {review?.submittedAt && (
              <span className="text-xs text-muted-foreground">
                {t("pages.analytics.submittedAt")}:{" "}
                {new Date(review.submittedAt).toLocaleString()}
              </span>
            )}
            {review?.publishedAt && (
              <span className="text-xs text-muted-foreground">
                {t("pages.analytics.publishedAt")}:{" "}
                {new Date(review.publishedAt).toLocaleString()}
              </span>
            )}
          </div>
          {review?.reviewNote && (
            <p className="text-xs text-muted-foreground">
              {t("pages.analytics.reviewNote")}: {review.reviewNote}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-8 max-w-xs text-xs"
              placeholder={t("pages.analytics.reviewNotePlaceholder")}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            {status === "draft" && (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void run(() => analyticsApi.submitDataset(datasetId))}
              >
                {t("pages.analytics.submitReview")}
              </Button>
            )}
            {status === "pending" && (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(() => analyticsApi.approveDataset(datasetId, note))
                  }
                >
                  {t("pages.analytics.approve")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void run(() => analyticsApi.rejectDataset(datasetId, note))
                  }
                >
                  {t("pages.analytics.reject")}
                </Button>
              </>
            )}
            {status === "published" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(() => analyticsApi.unpublishDataset(datasetId))
                }
              >
                {t("pages.analytics.unpublish")}
              </Button>
            )}
          </div>
        </div>

        <div className="rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">
              {t("pages.analytics.driftTitle")}
            </h3>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void checkDrift()}
            >
              {t("pages.analytics.checkDrift")}
            </Button>
          </div>
          {drift && (
            <div className="mt-2 flex flex-col gap-1 text-xs">
              {!drift.tableExists && (
                <span className="text-destructive">
                  {t("pages.analytics.tableMissing")}: {drift.table}
                </span>
              )}
              <span
                className={
                  driftIssues === 0 ? "text-muted-foreground" : "text-destructive"
                }
              >
                {driftIssues === 0
                  ? t("pages.analytics.driftHealthy")
                  : `${t("pages.analytics.driftIssues")}: ${driftIssues}`}
              </span>
              {drift.missingInDatabase.map((item) => (
                <span key={`missing-db-${item.column}`}>
                  {t("pages.analytics.missingInDatabase")}: {item.column}
                  {item.modelType ? ` (${item.modelType})` : ""}
                </span>
              ))}
              {drift.missingInModel.map((item) => (
                <span key={`missing-model-${item.name}`}>
                  {t("pages.analytics.missingInModel")}: {item.name}
                  {item.type ? ` (${item.type})` : ""}
                </span>
              ))}
              {drift.typeMismatch.map((item) => (
                <span key={`mismatch-${item.column}`}>
                  {t("pages.analytics.typeMismatch")}: {item.column}{" "}
                  {item.modelType} → {item.databaseType}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border p-3">
          <h3 className="mb-2 text-sm font-medium">
            {t("pages.analytics.versions")}
          </h3>
          {versions.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("pages.analytics.noVersions")}
            </p>
          ) : (
            <div className="flex flex-col gap-1 text-xs">
              {versions.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-md border px-2 py-1"
                >
                  <span>
                    v{item.version} · {new Date(item.publishedAt).toLocaleString()}
                  </span>
                  <span className="text-muted-foreground">
                    {item.snapshot.fields.length} {t("pages.analytics.fields")} ·{" "}
                    {item.snapshot.metrics.length} {t("pages.analytics.metrics")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}