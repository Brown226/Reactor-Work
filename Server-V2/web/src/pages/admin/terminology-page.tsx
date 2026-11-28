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
import { useTableQuery } from "@/hooks/use-table-query"
import {
  terminologyApi,
  type Terminology,
  type TerminologyInput,
} from "@/lib/reactor-governance-api"

const PAGE_SIZE = 20

type TerminologyForm = {
  term: string
  category: string
  aliases: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function splitAliases(value: string | null): string[] {
  return value
    ? value
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
    : []
}

export function TerminologyPage() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const tableQuery = useTableQuery(["search", "category"], PAGE_SIZE)
  const { filters, page, pageSize, setPage, setPageSize } = tableQuery
  const [search, setSearch] = useState(filters.search ?? "")
  const [category, setCategory] = useState(filters.category ?? "")
  const [categories, setCategories] = useState<string[]>([])
  const [defaultCategories, setDefaultCategories] = useState<string[]>([])
  const [response, setResponse] = useState<{
    key: string
    data?: Awaited<ReturnType<typeof terminologyApi.list>>
    error?: string
  }>()
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [form, setForm] = useState<TerminologyForm | null>(null)
  const [editing, setEditing] = useState<Terminology | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Terminology | null>(null)
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)

  const requestKey = JSON.stringify([
    page,
    pageSize,
    filters.search,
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
    setCategory(filters.category ?? "")
  }

  const loadCategories = () => {
    terminologyApi
      .categories()
      .then((result) => {
        setCategories(result.items.map((item) => item.value))
        setDefaultCategories(result.defaults)
      })
      .catch(() => {
        setCategories([])
        setDefaultCategories([])
      })
  }

  useEffect(() => {
    loadCategories()
  }, [revision])

  useEffect(() => {
    let cancelled = false
    terminologyApi
      .list({
        page,
        pageSize,
        search: filters.search,
        category: filters.category,
        sortField: "term",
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
    filters.category,
    revision,
    showToast,
  ])

  const categoryOptions = useMemo(
    () => [...new Set([...defaultCategories, ...categories])],
    [categories, defaultCategories]
  )
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const deletableRows = rows.filter((row) => !row.isBuiltin)
  const selectedOnPage = deletableRows.filter((row) =>
    selected.has(row.id)
  ).length
  const allOnPageSelected =
    deletableRows.length > 0 && selectedOnPage === deletableRows.length

  const applySearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    tableQuery.commit({ search: search.trim(), category })
  }

  const resetFilters = () => {
    setSearch("")
    setCategory("")
    tableQuery.commit({ search: "", category: "" })
  }

  const toggleAll = (checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current)
      for (const row of deletableRows) {
        if (checked) next.add(row.id)
        else next.delete(row.id)
      }
      return next
    })
  }

  const openCreate = () => {
    setEditing(null)
    setForm({
      term: "",
      category:
        categoryOptions[0] ?? t("pages.governance.terminology.defaultCategory"),
      aliases: "",
    })
  }

  const openEdit = (row: Terminology) => {
    setEditing(row)
    setForm({
      term: row.term,
      category: row.category,
      aliases: row.aliases ?? "",
    })
  }

  const submitForm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!form?.term.trim()) {
      showToast({
        status: "error",
        title: t("pages.governance.common.required"),
      })
      return
    }
    const input: TerminologyInput = {
      term: form.term.trim(),
      category: form.category.trim() || undefined,
      aliases: form.aliases.trim(),
    }
    setBusy(true)
    try {
      if (editing) {
        await terminologyApi.update(editing.id, input)
        showToast({
          status: "success",
          title: t("pages.governance.common.saved"),
        })
      } else {
        await terminologyApi.create(input)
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
      await terminologyApi.delete(pendingDelete.id)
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
      await terminologyApi.bulkDelete([...selected])
      showToast({
        status: "success",
        title: t("pages.governance.common.deleted"),
      })
      setBulkDeleteOpen(false)
      setSelected(new Set())
      setRevision((value) => value + 1)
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
      const items = rawItems.flatMap((entry): TerminologyInput[] => {
        if (typeof entry !== "object" || entry === null) return []
        const item = entry as Record<string, unknown>
        const term = String(item.term ?? "").trim()
        if (!term) return []
        const aliases = item.aliases
        return [
          {
            term,
            category: String(item.category ?? "") || undefined,
            aliases: Array.isArray(aliases)
              ? aliases.map(String)
              : String(aliases ?? ""),
          },
        ]
      })
      if (items.length === 0) {
        throw new Error(t("pages.governance.common.importInvalid"))
      }
      await terminologyApi.import(items)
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
                  "pages.governance.terminology.searchPlaceholder"
                )}
                aria-label={t(
                  "pages.governance.terminology.searchPlaceholder"
                )}
              />
              <Select
                items={[
                  {
                    value: "all",
                    label: t("pages.governance.common.allCategories"),
                  },
                  ...categoryOptions.map((value) => ({ value, label: value })),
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
                    {categoryOptions.map((value) => (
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
              aria-label={t("pages.governance.terminology.title")}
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
                      disabled={deletableRows.length === 0}
                      aria-label={t("pages.governance.common.selectAll")}
                      onCheckedChange={(checked) => toggleAll(checked)}
                    />
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.terminology.columns.term")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.terminology.columns.aliases")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.terminology.columns.category")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.terminology.columns.source")}
                  </TableHead>
                  <TableHead className="pe-[var(--card-spacing)] text-end">
                    {t("pages.governance.common.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={!rows.length ? "h-full" : undefined}>
                {rows.length ? (
                  rows.map((row) => {
                    const aliases = splitAliases(row.aliases)
                    return (
                      <TableRow key={row.id}>
                        <TableCell className="ps-[var(--card-spacing)]">
                          <Checkbox
                            checked={selected.has(row.id)}
                            disabled={row.isBuiltin}
                            aria-label={t(
                              "pages.governance.common.selectRow",
                              { name: row.term }
                            )}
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
                        <TableCell className="font-medium">
                          {row.term}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {aliases.length ? (
                              aliases.map((alias) => (
                                <Badge key={alias} variant="outline">
                                  {alias}
                                </Badge>
                              ))
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>{row.category}</TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              row.isBuiltin
                                ? "outline"
                                : "successOutline"
                            }
                          >
                            {row.isBuiltin
                              ? t(
                                  "pages.governance.terminology.sourceBuiltin"
                                )
                              : t(
                                  "pages.governance.terminology.sourceCustom"
                                )}
                          </Badge>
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
                              disabled={row.isBuiltin}
                              title={
                                row.isBuiltin
                                  ? t(
                                      "pages.governance.terminology.builtinDeleteDisabled"
                                    )
                                  : undefined
                              }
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
                    )
                  })
                ) : (
                  <TableRow className="h-full">
                    <TableCell
                      colSpan={6}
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
          className="sm:max-w-lg"
          closeLabel={t("common.close")}
        >
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("pages.governance.terminology.editTitle")
                : t("pages.governance.terminology.createTitle")}
            </DialogTitle>
          </DialogHeader>
          {form && (
            <form className="flex flex-col gap-5" onSubmit={submitForm}>
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor="terminology-term">
                    {t("pages.governance.terminology.term")}
                  </FieldLabel>
                  <Input
                    id="terminology-term"
                    value={form.term}
                    placeholder={t(
                      "pages.governance.terminology.termPlaceholder"
                    )}
                    onChange={(event) =>
                      setForm({ ...form, term: event.target.value })
                    }
                    required
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="terminology-category">
                    {t("pages.governance.common.category")}
                  </FieldLabel>
                  <Input
                    id="terminology-category"
                    value={form.category}
                    onChange={(event) =>
                      setForm({ ...form, category: event.target.value })
                    }
                    list="terminology-category-options"
                  />
                  <datalist id="terminology-category-options">
                    {categoryOptions.map((value) => (
                      <option key={value} value={value} />
                    ))}
                  </datalist>
                </Field>
                <Field>
                  <FieldLabel htmlFor="terminology-aliases">
                    {t("pages.governance.terminology.aliases")}
                  </FieldLabel>
                  <Input
                    id="terminology-aliases"
                    value={form.aliases}
                    placeholder={t(
                      "pages.governance.terminology.aliasesHint"
                    )}
                    onChange={(event) =>
                      setForm({ ...form, aliases: event.target.value })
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
                name: pendingDelete?.term ?? "",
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
