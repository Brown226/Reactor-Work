import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
  Search02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { useTableQuery } from "@/hooks/use-table-query"
import {
  standardsApi,
  type Standard,
  type StandardInput,
  type StandardStatus,
} from "@/lib/reactor-governance-api"

const PAGE_SIZE = 20
const STATUSES: StandardStatus[] = [
  "current",
  "upcoming",
  "abolished",
  "unknown",
]

type StandardForm = {
  standardNo: string
  standardName: string
  status: StandardStatus
  category: string
  publishDate: string
  implementDate: string
  abolishDate: string
  replaceInfo: string
  ident: string
}

const EMPTY_FORM: StandardForm = {
  standardNo: "",
  standardName: "",
  status: "current",
  category: "",
  publishDate: "",
  implementDate: "",
  abolishDate: "",
  replaceInfo: "",
  ident: "",
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function toForm(row: Standard): StandardForm {
  return {
    standardNo: row.standardNo,
    standardName: row.standardName,
    status: row.status,
    category: row.category ?? "",
    publishDate: row.publishDate?.slice(0, 10) ?? "",
    implementDate: row.implementDate?.slice(0, 10) ?? "",
    abolishDate: row.abolishDate?.slice(0, 10) ?? "",
    replaceInfo: row.replaceInfo ?? "",
    ident: row.ident ?? "",
  }
}

function toInput(form: StandardForm): StandardInput {
  return {
    standardNo: form.standardNo.trim(),
    standardName: form.standardName.trim(),
    status: form.status,
    category: form.category.trim() || null,
    publishDate: form.publishDate || null,
    implementDate: form.implementDate || null,
    abolishDate: form.abolishDate || null,
    replaceInfo: form.replaceInfo.trim() || null,
    ident: form.ident.trim() || null,
  }
}

function statusVariant(
  status: StandardStatus
): "successOutline" | "warningOutline" | "outline" {
  if (status === "current") return "successOutline"
  if (status === "upcoming") return "warningOutline"
  return "outline"
}

function triggerDownload(blob: Blob, fileName: string) {
  const href = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = href
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(href)
}

export function StandardsPage() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const tableQuery = useTableQuery(["search", "status", "category"], PAGE_SIZE)
  const { filters, page, pageSize, setPage, setPageSize } = tableQuery
  const [search, setSearch] = useState(filters.search ?? "")
  const [status, setStatus] = useState<StandardStatus | "">(
    STATUSES.includes(filters.status as StandardStatus)
      ? (filters.status as StandardStatus)
      : ""
  )
  const [category, setCategory] = useState(filters.category ?? "")
  const [categories, setCategories] = useState<string[]>([])
  const [response, setResponse] = useState<{
    key: string
    data?: Awaited<ReturnType<typeof standardsApi.list>>
    error?: string
  }>()
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [form, setForm] = useState<StandardForm | null>(null)
  const [editing, setEditing] = useState<Standard | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Standard | null>(null)
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importingExcel, setImportingExcel] = useState(false)

  const requestKey = JSON.stringify([
    page,
    pageSize,
    filters.search,
    filters.status,
    filters.category,
    revision,
  ])
  const loading = response?.key !== requestKey
  const error = response?.key === requestKey ? (response.error ?? "") : ""
  const rows = response?.key === requestKey ? (response.data?.items ?? []) : []
  const total = response?.key === requestKey ? (response.data?.total ?? 0) : 0
  const selectionKey = JSON.stringify([
    page,
    pageSize,
    filters.search,
    filters.status,
    filters.category,
  ])
  const [previousSelectionKey, setPreviousSelectionKey] =
    useState(selectionKey)
  if (previousSelectionKey !== selectionKey) {
    setPreviousSelectionKey(selectionKey)
    setSelected(new Set())
  }

  const [previousFilterQuery, setPreviousFilterQuery] = useState(
    tableQuery.filterQuery
  )
  if (previousFilterQuery !== tableQuery.filterQuery) {
    setPreviousFilterQuery(tableQuery.filterQuery)
    setSearch(filters.search ?? "")
    setStatus(
      STATUSES.includes(filters.status as StandardStatus)
        ? (filters.status as StandardStatus)
        : ""
    )
    setCategory(filters.category ?? "")
  }

  useEffect(() => {
    standardsApi
      .categories()
      .then((items) => setCategories(items.map((item) => item.value)))
      .catch(() => setCategories([]))
  }, [])

  useEffect(() => {
    let cancelled = false
    standardsApi
      .list({
        page,
        pageSize,
        search: filters.search,
        status: (filters.status as StandardStatus | undefined) ?? "",
        category: filters.category,
        sortField: "standardNo",
        sortOrder: "asc",
      })
      .then((result) => {
        if (!cancelled) setResponse({ key: requestKey, data: result })
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const message = messageOf(reason)
        setResponse({ key: requestKey, error: message })
        showToast({ status: "error", title: message })
      })
    return () => {
      cancelled = true
    }
  }, [
    requestKey,
    page,
    pageSize,
    filters.search,
    filters.status,
    filters.category,
    revision,
    showToast,
  ])

  const statusItems = useMemo(
    () =>
      STATUSES.map((value) => ({
        value,
        label: t(`pages.governance.standards.statuses.${value}`),
      })),
    [t]
  )
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const selectedOnPage = rows.filter((row) => selected.has(row.id)).length
  const allOnPageSelected = rows.length > 0 && selectedOnPage === rows.length

  const openCreate = () => {
    setEditing(null)
    setForm({ ...EMPTY_FORM })
  }

  const openEdit = (row: Standard) => {
    setEditing(row)
    setForm(toForm(row))
  }

  const applySearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    tableQuery.commit({
      search: search.trim(),
      status,
      category,
    })
  }

  const resetFilters = () => {
    setSearch("")
    setStatus("")
    setCategory("")
    tableQuery.commit({ search: "", status: "", category: "" })
  }

  const toggleAll = (checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current)
      for (const row of rows) {
        if (checked) next.add(row.id)
        else next.delete(row.id)
      }
      return next
    })
  }

  const submitForm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!form) return
    if (!form.standardNo.trim() || !form.standardName.trim()) {
      showToast({
        status: "error",
        title: t("pages.governance.common.required"),
      })
      return
    }
    setBusy(true)
    try {
      if (editing) {
        await standardsApi.update(editing.id, toInput(form))
        showToast({
          status: "success",
          title: t("pages.governance.common.saved"),
        })
      } else {
        await standardsApi.create(toInput(form))
        showToast({
          status: "success",
          title: t("pages.governance.common.created"),
        })
      }
      setForm(null)
      setEditing(null)
      setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    if (!pendingDelete) return
    setBusy(true)
    try {
      await standardsApi.delete(pendingDelete.id)
      showToast({
        status: "success",
        title: t("pages.governance.common.deleted"),
      })
      setPendingDelete(null)
      if (rows.length === 1 && page > 1) setPage(page - 1)
      else setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const confirmBulkDelete = async () => {
    if (selected.size === 0) return
    setBusy(true)
    try {
      await standardsApi.bulkDelete([...selected])
      showToast({
        status: "success",
        title: t("pages.governance.common.deleted"),
      })
      setBulkDeleteOpen(false)
      setSelected(new Set())
      if (selected.size >= rows.length && page > 1) setPage(page - 1)
      else setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const importFile = async (file: File | null) => {
    if (!file) return
    setImporting(true)
    try {
      const parsed: unknown = JSON.parse(await file.text())
      const rawItems = Array.isArray(parsed)
        ? parsed
        : typeof parsed === "object" &&
            parsed !== null &&
            Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : null
      if (!rawItems) {
        throw new Error(t("pages.governance.common.importInvalid"))
      }
      const items = rawItems.flatMap((entry): StandardInput[] => {
        if (typeof entry !== "object" || entry === null) return []
        const item = entry as Record<string, unknown>
        const standardNo = String(
          item.standardNo ?? item.standard_no ?? ""
        ).trim()
        const standardName = String(
          item.standardName ?? item.standard_name ?? ""
        ).trim()
        if (!standardNo || !standardName) return []
        return [
          {
            standardNo,
            standardName,
            status: STATUSES.includes(item.status as StandardStatus)
              ? (item.status as StandardStatus)
              : "unknown",
            category: String(item.category ?? "") || null,
            publishDate:
              String(item.publishDate ?? item.publish_date ?? "") || null,
            implementDate:
              String(item.implementDate ?? item.implement_date ?? "") || null,
            abolishDate:
              String(item.abolishDate ?? item.abolish_date ?? "") || null,
            replaceInfo:
              String(item.replaceInfo ?? item.replace_info ?? "") || null,
            ident: String(item.ident ?? "") || null,
          },
        ]
      })
      if (items.length === 0) {
        throw new Error(t("pages.governance.common.importInvalid"))
      }
      await standardsApi.import(items)
      showToast({
        status: "success",
        title: t("pages.governance.common.importDone"),
      })
      setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setImporting(false)
    }
  }

  const exportCsv = async () => {
    setBusy(true)
    try {
      const blob = await standardsApi.export({
        search: filters.search,
        status: (filters.status as StandardStatus | undefined) ?? "",
        category: filters.category,
      })
      triggerDownload(blob, "standards-export.csv")
      showToast({
        status: "success",
        title: t("pages.governance.standards.exportDone"),
      })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const downloadTemplate = async () => {
    setBusy(true)
    try {
      triggerDownload(await standardsApi.template(), "standards-template.xlsx")
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const exportXlsx = async () => {
    setBusy(true)
    try {
      const blob = await standardsApi.exportXlsx({
        search: filters.search,
        status: (filters.status as StandardStatus | undefined) ?? "",
        category: filters.category,
      })
      triggerDownload(blob, "standards-export.xlsx")
      showToast({
        status: "success",
        title: t("pages.governance.standards.exportDone"),
      })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const importExcelFile = async (file: File | null) => {
    if (!file) return
    setImportingExcel(true)
    try {
      const result = await standardsApi.importExcel(file)
      showToast({
        status: "success",
        title: t("pages.governance.common.importDone"),
        description: t("pages.governance.standards.excelImportResult", {
          inserted: result.inserted,
          skipped: result.skipped,
          invalid: result.invalid,
        }),
      })
      setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setImportingExcel(false)
    }
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <div className="flex flex-wrap items-center gap-2 px-[var(--card-spacing)]">
            <form
              onSubmit={applySearch}
              className="flex flex-wrap items-center gap-2"
            >
              <Input
                className="w-52"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t(
                  "pages.governance.standards.searchPlaceholder"
                )}
                aria-label={t(
                  "pages.governance.standards.searchPlaceholder"
                )}
              />
              <Select
                items={[
                  {
                    value: "all",
                    label: t("pages.governance.common.allStatus"),
                  },
                  ...statusItems,
                ]}
                value={status || "all"}
                onValueChange={(value) => {
                  if (value)
                    setStatus(
                      value === "all" ? "" : (value as StandardStatus)
                    )
                }}
              >
                <SelectTrigger aria-label={t("pages.governance.common.status")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">
                      {t("pages.governance.common.allStatus")}
                    </SelectItem>
                    {statusItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Select
                items={[
                  {
                    value: "all",
                    label: t("pages.governance.common.allCategories"),
                  },
                  ...categories.map((value) => ({ value, label: value })),
                ]}
                value={category || "all"}
                onValueChange={(value) =>
                  setCategory(value === "all" ? "" : (value ?? ""))
                }
              >
                <SelectTrigger
                  aria-label={t("pages.governance.common.category")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">
                      {t("pages.governance.common.allCategories")}
                    </SelectItem>
                    {categories.map((value) => (
                      <SelectItem key={value} value={value}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Button type="submit" disabled={loading}>
                <HugeiconsIcon icon={Search02Icon} data-icon="inline-start" />
                {t("pages.governance.common.search")}
              </Button>
              <Button type="button" variant="outline" onClick={resetFilters}>
                {t("pages.governance.common.reset")}
              </Button>
            </form>
            <div className="ms-auto flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                {t("pages.governance.common.total", { count: total })}
              </Badge>
              <Button
                type="button"
                variant="outline"
                disabled={busy || importing}
                onClick={() => setRevision((value) => value + 1)}
              >
                {t("pages.governance.common.refresh")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void downloadTemplate()}
              >
                {t("pages.governance.standards.downloadTemplate")}
              </Button>
              <label className="inline-flex">
                <input
                  className="sr-only"
                  type="file"
                  accept=".json,application/json"
                  disabled={importing}
                  onChange={(event) => {
                    void importFile(event.target.files?.[0] ?? null)
                    event.target.value = ""
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  loading={importing}
                  render={<span />}
                >
                  {t("pages.governance.common.importJson")}
                </Button>
              </label>
              <label className="inline-flex">
                <input
                  className="sr-only"
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  disabled={importingExcel}
                  onChange={(event) => {
                    void importExcelFile(event.target.files?.[0] ?? null)
                    event.target.value = ""
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  loading={importingExcel}
                  render={<span />}
                >
                  {t("pages.governance.standards.importExcel")}
                </Button>
              </label>
              <Button
                type="button"
                variant="outline"
                disabled={busy || total === 0}
                onClick={() => void exportCsv()}
              >
                {t("pages.governance.common.exportCsv")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || total === 0}
                onClick={() => void exportXlsx()}
              >
                {t("pages.governance.standards.exportExcel")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={selected.size === 0 || busy}
                onClick={() => setBulkDeleteOpen(true)}
              >
                <HugeiconsIcon icon={Delete02Icon} data-icon="inline-start" />
                {t("pages.governance.common.bulkDelete")}
              </Button>
              <Button type="button" onClick={openCreate} disabled={busy}>
                <HugeiconsIcon icon={PlusSignIcon} data-icon="inline-start" />
                {t("pages.governance.common.create")}
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto [&_[data-slot=table-container]]:h-full">
            <Table
              className={!rows.length ? "h-full" : undefined}
              aria-label={t("pages.governance.standards.title")}
              aria-busy={loading}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="w-10 ps-[var(--card-spacing)]">
                    <Checkbox
                      checked={allOnPageSelected}
                      indeterminate={
                        selectedOnPage > 0 && !allOnPageSelected
                      }
                      disabled={rows.length === 0}
                      aria-label={t("pages.governance.common.selectAll")}
                      onCheckedChange={(checked) => toggleAll(checked)}
                    />
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.standards.columns.standardNo")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.standards.columns.standardName")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.standards.columns.status")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.standards.columns.category")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.standards.columns.publishDate")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.standards.columns.implementDate")}
                  </TableHead>
                  <TableHead className="pe-[var(--card-spacing)] text-end">
                    {t("pages.governance.common.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={!rows.length ? "h-full" : undefined}>
                {rows.length ? (
                  rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="ps-[var(--card-spacing)]">
                        <Checkbox
                          checked={selected.has(row.id)}
                          aria-label={t("pages.governance.common.selectRow", {
                            name: row.standardNo,
                          })}
                          onCheckedChange={(checked) =>
                            setSelected((current) => {
                              const next = new Set(current)
                              if (checked) next.add(row.id)
                              else next.delete(row.id)
                              return next
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className="font-mono font-medium">
                        {row.standardNo}
                      </TableCell>
                      <TableCell
                        className="max-w-96 truncate"
                        title={row.standardName}
                      >
                        {row.standardName}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(row.status)}>
                          {t(
                            `pages.governance.standards.statuses.${row.status}`
                          )}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {row.category || "—"}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {row.publishDate?.slice(0, 10) || "—"}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {row.implementDate?.slice(0, 10) || "—"}
                      </TableCell>
                      <TableCell className="pe-[var(--card-spacing)]">
                        <div className="flex justify-end gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => openEdit(row)}
                          >
                            <HugeiconsIcon
                              icon={Edit02Icon}
                              data-icon="inline-start"
                            />
                            {t("pages.governance.common.edit")}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            className="text-destructive"
                            onClick={() => setPendingDelete(row)}
                          >
                            <HugeiconsIcon
                              icon={Delete02Icon}
                              data-icon="inline-start"
                            />
                            {t("pages.governance.common.delete")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow className="h-full">
                    <TableCell
                      colSpan={8}
                      className="h-full py-12 text-center text-muted-foreground"
                    >
                      {loading ? (
                        <TableLoading />
                      ) : error ? (
                        <TableLoadError
                          error={error}
                          onRetry={() =>
                            setRevision((value) => value + 1)
                          }
                        />
                      ) : (
                        t("pages.governance.common.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          <TablePagination
            page={page}
            pageSize={pageSize}
            itemCount={rows.length}
            total={total}
            loading={loading}
            error={Boolean(error)}
            onPageSizeChange={setPageSize}
            onPrevious={() => setPage(Math.max(1, page - 1))}
            onNext={() => setPage(Math.min(pageCount, page + 1))}
          />
        </CardContent>
      </Card>

      <Dialog
        open={form !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setForm(null)
            setEditing(null)
          }
        }}
      >
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
          closeLabel={t("common.close")}
        >
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("pages.governance.standards.editTitle")
                : t("pages.governance.standards.createTitle")}
            </DialogTitle>
          </DialogHeader>
          {form && (
            <form className="flex flex-col gap-5" onSubmit={submitForm}>
              <FieldGroup className="gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="standard-no">
                      {t("pages.governance.standards.number")}
                    </FieldLabel>
                    <Input
                      id="standard-no"
                      value={form.standardNo}
                      placeholder={t(
                        "pages.governance.standards.numberPlaceholder"
                      )}
                      onChange={(event) =>
                        setForm({ ...form, standardNo: event.target.value })
                      }
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="standard-name">
                      {t("pages.governance.standards.name")}
                    </FieldLabel>
                    <Input
                      id="standard-name"
                      value={form.standardName}
                      placeholder={t(
                        "pages.governance.standards.namePlaceholder"
                      )}
                      onChange={(event) =>
                        setForm({ ...form, standardName: event.target.value })
                      }
                      required
                    />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="standard-status">
                      {t("pages.governance.common.status")}
                    </FieldLabel>
                    <Select
                      items={statusItems}
                      value={form.status}
                      onValueChange={(value) => {
                        if (value)
                          setForm({
                            ...form,
                            status: value as StandardStatus,
                          })
                      }}
                    >
                      <SelectTrigger id="standard-status" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {statusItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="standard-category">
                      {t("pages.governance.common.category")}
                    </FieldLabel>
                    <Input
                      id="standard-category"
                      value={form.category}
                      onChange={(event) =>
                        setForm({ ...form, category: event.target.value })
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="standard-ident">
                      {t("pages.governance.standards.ident")}
                    </FieldLabel>
                    <Input
                      id="standard-ident"
                      value={form.ident}
                      onChange={(event) =>
                        setForm({ ...form, ident: event.target.value })
                      }
                    />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="standard-publish-date">
                      {t("pages.governance.standards.publishDate")}
                    </FieldLabel>
                    <Input
                      id="standard-publish-date"
                      type="date"
                      value={form.publishDate}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          publishDate: event.target.value,
                        })
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="standard-implement-date">
                      {t("pages.governance.standards.implementDate")}
                    </FieldLabel>
                    <Input
                      id="standard-implement-date"
                      type="date"
                      value={form.implementDate}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          implementDate: event.target.value,
                        })
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="standard-abolish-date">
                      {t("pages.governance.standards.abolishDate")}
                    </FieldLabel>
                    <Input
                      id="standard-abolish-date"
                      type="date"
                      value={form.abolishDate}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          abolishDate: event.target.value,
                        })
                      }
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="standard-replace-info">
                    {t("pages.governance.standards.replaceInfo")}
                  </FieldLabel>
                  <Textarea
                    id="standard-replace-info"
                    value={form.replaceInfo}
                    onChange={(event) =>
                      setForm({ ...form, replaceInfo: event.target.value })
                    }
                  />
                </Field>
              </FieldGroup>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setForm(null)
                    setEditing(null)
                  }}
                >
                  {t("pages.governance.common.cancel")}
                </Button>
                <Button type="submit" loading={busy}>
                  {t("pages.governance.common.save")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setPendingDelete(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("pages.governance.common.confirmDeleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("pages.governance.common.confirmDeleteDescription", {
                name: pendingDelete?.standardNo ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t("pages.governance.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              loading={busy}
              onClick={() => void confirmDelete()}
            >
              {t("pages.governance.common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={bulkDeleteOpen}
        onOpenChange={(open) => {
          if (!open && !busy) setBulkDeleteOpen(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("pages.governance.common.confirmBulkDeleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("pages.governance.common.confirmBulkDeleteDescription", {
                count: selected.size,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t("pages.governance.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              loading={busy}
              onClick={() => void confirmBulkDelete()}
            >
              {t("pages.governance.common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
