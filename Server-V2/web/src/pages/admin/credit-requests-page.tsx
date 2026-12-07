import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { credits, dateTime } from "@/lib/billing"
import {
  approveCreditRequest,
  listCreditRequests,
  rejectCreditRequest,
  type CreditRequest,
  type CreditRequestStatus,
} from "@/lib/credit-requests"

const PAGE_SIZE = 20
const STATUS_FILTERS = ["pending", "approved", "rejected", "all"] as const
type StatusFilter = (typeof STATUS_FILTERS)[number]
type Review = { kind: "approve" | "reject"; request: CreditRequest }

const statusVariant = (status: CreditRequestStatus) =>
  status === "approved"
    ? "successOutline"
    : status === "rejected"
      ? "destructiveOutline"
      : "warningOutline"

export function CreditRequestsPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const [filter, setFilter] = useState<StatusFilter>("pending")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(PAGE_SIZE)
  const [reloadToken, setReloadToken] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    items: CreditRequest[]
    total: number
  } | null>(null)
  const [failure, setFailure] = useState<{
    key: string
    message: string
  } | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [note, setNote] = useState("")
  const [acting, setActing] = useState(false)
  const requestKey = `${filter}:${page}:${pageSize}:${reloadToken}`

  useEffect(() => {
    let cancelled = false
    listCreditRequests({
      status: filter === "all" ? undefined : filter,
      page,
      pageSize,
    })
      .then((result) => {
        if (!cancelled) {
          setResponse({
            key: requestKey,
            items: result.items,
            total: result.total,
          })
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setFailure({
            key: requestKey,
            message: cause instanceof Error ? cause.message : String(cause),
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [filter, page, pageSize, requestKey])

  const loading = response?.key !== requestKey
  const error = failure?.key === requestKey ? failure.message : ""
  const items = response?.key === requestKey ? response.items : []
  const total = response?.key === requestKey ? response.total : 0

  const openReview = (kind: Review["kind"], request: CreditRequest) => {
    setReview({ kind, request })
    setNote("")
  }

  const submitReview = async () => {
    if (!review) return
    if (note.trim().length > 500) {
      showToast({
        status: "error",
        title: t("pages.batch3.creditRequests.noteTooLong"),
      })
      return
    }
    setActing(true)
    try {
      if (review.kind === "approve") {
        await approveCreditRequest(review.request.id, note.trim())
      } else {
        await rejectCreditRequest(review.request.id, note.trim())
      }
      showToast({
        status: "success",
        title: t(
          review.kind === "approve"
            ? "pages.batch3.creditRequests.approvedToast"
            : "pages.batch3.creditRequests.rejectedToast"
        ),
      })
      setReview(null)
      setReloadToken((value) => value + 1)
    } catch (cause) {
      showToast({
        status: "error",
        title: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      setActing(false)
    }
  }

  return (
    <div className="space-y-4" data-testid="credit-requests-page">
      <Card>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Select
              value={filter}
              onValueChange={(value) => {
                setFilter(value as StatusFilter)
                setPage(1)
              }}
            >
              <SelectTrigger className="w-40">
                <SelectValue>
                  {t(`pages.batch3.creditRequests.filters.${filter}`)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {STATUS_FILTERS.map((status) => (
                    <SelectItem key={status} value={status}>
                      {t(`pages.batch3.creditRequests.filters.${status}`)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              disabled={loading}
              onClick={() => setReloadToken((value) => value + 1)}
            >
              {t("pages.batch3.creditRequests.refresh")}
            </Button>
          </div>

          {error ? (
            <TableLoadError
              error={error}
              onRetry={() => setReloadToken((value) => value + 1)}
            />
          ) : loading ? (
            <TableLoading />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    {t("pages.batch3.creditRequests.applicant")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.creditRequests.amount")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.creditRequests.reason")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.creditRequests.status")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.creditRequests.requestedAt")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.creditRequests.reviewedBy")}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("pages.batch3.creditRequests.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={7}
                      className="text-center text-muted-foreground"
                    >
                      {t("pages.batch3.creditRequests.empty")}
                    </TableCell>
                  </TableRow>
                ) : (
                  items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell>
                        <div className="font-medium">
                          {item.user_name || item.user_id}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {item.user_email}
                        </div>
                      </TableCell>
                      <TableCell>{credits(item.amount, locale, 2)}</TableCell>
                      <TableCell className="max-w-72 whitespace-pre-wrap break-words">
                        {item.reason}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(item.status)}>
                          {t(
                            `pages.batch3.creditRequests.statuses.${item.status}`
                          )}
                        </Badge>
                      </TableCell>
                      <TableCell>{dateTime(item.requested_at)}</TableCell>
                      <TableCell>
                        {item.reviewed_by_name ? (
                          <div>
                            <div>{item.reviewed_by_name}</div>
                            <div className="text-xs text-muted-foreground">
                              {dateTime(item.reviewed_at ?? undefined)}
                            </div>
                            {item.review_note ? (
                              <div className="text-xs text-muted-foreground">
                                {item.review_note}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {item.status === "pending" ? (
                          <div className="flex justify-end gap-2">
                            <Button
                              size="sm"
                              onClick={() => openReview("approve", item)}
                            >
                              {t("pages.batch3.creditRequests.approve")}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openReview("reject", item)}
                            >
                              {t("pages.batch3.creditRequests.reject")}
                            </Button>
                          </div>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <TablePagination
        page={page}
        pageSize={pageSize}
        itemCount={items.length}
        total={total}
        loading={loading}
        error={Boolean(error)}
        onPageSizeChange={(size) => {
          setPageSize(size)
          setPage(1)
        }}
        onPrevious={() => setPage((value) => Math.max(1, value - 1))}
        onNext={() => setPage((value) => value + 1)}
      />

      {review ? (
        <Dialog open onOpenChange={(open) => !open && setReview(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {t(
                  review?.kind === "approve"
                    ? "pages.batch3.creditRequests.approveTitle"
                    : "pages.batch3.creditRequests.rejectTitle"
                )}
              </DialogTitle>
              <DialogDescription>
                {review
                  ? t("pages.batch3.creditRequests.dialogHint", {
                      name: review.request.user_name || review.request.user_id,
                      amount: credits(review.request.amount, locale, 2),
                    })
                  : null}
              </DialogDescription>
            </DialogHeader>
            <Input
              value={note}
              maxLength={500}
              placeholder={t("pages.batch3.creditRequests.notePlaceholder")}
              onChange={(event) => setNote(event.target.value)}
            />
            <DialogFooter>
              <Button variant="outline" onClick={() => setReview(null)}>
                {t("pages.batch3.creditRequests.cancel")}
              </Button>
              <Button loading={acting} onClick={() => void submitReview()}>
                {t(
                  review?.kind === "approve"
                    ? "pages.batch3.creditRequests.approve"
                    : "pages.batch3.creditRequests.reject"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
