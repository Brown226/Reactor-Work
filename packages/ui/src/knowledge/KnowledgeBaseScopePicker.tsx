import { ChevronDownIcon, DatabaseIcon } from "lucide-react";

import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { KnowledgeBaseSummary } from "@/knowledge/useKnowledgeBases.js";
import { cn } from "@/components/lib/utils.js";

export type KnowledgeScopeMode = "inherit" | "specified" | "disabled";

export interface KnowledgeBaseScopePickerProps {
  value: string[] | null | undefined;
  onChange: (value: string[] | null) => void;
  bases: readonly KnowledgeBaseSummary[];
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  triggerClassName?: string;
}

export function resolveKnowledgeScopeMode(
  value: string[] | null | undefined,
): KnowledgeScopeMode {
  if (value == null) return "inherit";
  return value.length === 0 ? "disabled" : "specified";
}

/** 指定态的全选仍是显式 ID 数组；空数组只代表禁用，不能复用全局设置的不限制语义。 */
export function toggleKnowledgeBase(
  value: string[] | null | undefined,
  id: string,
): string[] | null {
  const selected = new Set(value ?? []);
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  return [...selected];
}

export function KnowledgeBaseScopePicker({
  value,
  onChange,
  bases,
  loading = false,
  error = null,
  onRefresh,
  disabled = false,
  align = "end",
  triggerClassName,
}: KnowledgeBaseScopePickerProps) {
  const { intl } = useZCodeIntl();
  const mode = resolveKnowledgeScopeMode(value);
  const modeLabel = intl.formatMessage({ id: `knowledge.scope.mode.${mode}` });
  const scopeJson = JSON.stringify(value ?? null);

  return (
    <Select
      value={mode}
      disabled={disabled}
      onValueChange={(next) => {
        if (next === "inherit") onChange(null);
        else if (next === "disabled") onChange([]);
        else onChange(value && value.length > 0 ? value : (bases[0] ? [bases[0].id] : []));
      }}
    >
      <SelectTrigger
        size="sm"
        className={cn("w-fit max-w-64", triggerClassName)}
        aria-label={intl.formatMessage({ id: "knowledge.scope.label" })}
        data-testid="composer-knowledge-scope-mode-trigger"
        data-knowledge-scope={scopeJson}
      >
        <DatabaseIcon className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden />
        <SelectValue>{modeLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent align={align}>
        <SelectItem value="inherit" data-testid="composer-knowledge-scope-mode-inherit">
          {intl.formatMessage({ id: "knowledge.scope.mode.inherit" })}
        </SelectItem>
        <SelectItem value="specified" data-testid="composer-knowledge-scope-mode-specified">
          {intl.formatMessage({ id: "knowledge.scope.mode.specified" })}
        </SelectItem>
        <SelectItem value="disabled" data-testid="composer-knowledge-scope-mode-disabled">
          {intl.formatMessage({ id: "knowledge.scope.mode.disabled" })}
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

export function KnowledgeBaseScopePickerPanel({
  value,
  onChange,
  bases,
  loading = false,
  error = null,
  onRefresh,
  disabled = false,
  open,
  onOpenChange,
  align = "end",
  triggerClassName,
}: KnowledgeBaseScopePickerProps & {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { intl } = useZCodeIntl();
  const mode = resolveKnowledgeScopeMode(value);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          className={cn("h-7 max-w-64 gap-1 px-2", triggerClassName)}
          data-testid="composer-knowledge-scope-trigger"
          data-knowledge-scope={JSON.stringify(value ?? null)}
          aria-label={intl.formatMessage({ id: "knowledge.scope.label" })}
        >
          <DatabaseIcon className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden />
          <span className="truncate text-ui-sm">
            {intl.formatMessage({ id: `knowledge.scope.mode.${mode}` })}
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-foreground-subtlest" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} className="w-72 gap-3 p-3">
        <KnowledgeBaseScopePicker
          value={value}
          onChange={onChange}
          bases={bases}
          disabled={disabled}
          align="start"
          triggerClassName="w-full"
        />
        <KnowledgeBaseScopeOptions
          value={value}
          onChange={onChange}
          bases={bases}
          loading={loading}
          error={error}
          onRefresh={onRefresh}
          disabled={disabled || mode !== "specified"}
        />
      </PopoverContent>
    </Popover>
  );
}

export function KnowledgeBaseScopeOptions({
  value,
  onChange,
  bases,
  loading = false,
  error = null,
  onRefresh,
  disabled = false,
}: Omit<KnowledgeBaseScopePickerProps, "align" | "triggerClassName">) {
  const { intl } = useZCodeIntl();
  const selected = new Set(value ?? []);
  const knownIds = new Set(bases.map((base) => base.id));
  const missingIds = [...selected].filter((id) => !knownIds.has(id));
  const rows = [
    ...bases.map((base) => ({ id: base.id, name: base.name, available: true })),
    ...missingIds.map((id) => ({ id, name: id, available: false })),
  ];

  return (
    <div className="space-y-2">
      {loading ? (
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.knowledge.agentScopeLoading" })}
        </p>
      ) : null}
      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-ui-sm text-destructive">
          <span>{intl.formatMessage({ id: "settings.knowledge.agentScopeLoadFailed" })}</span>
          {onRefresh ? (
            <Button type="button" size="xs" variant="ghost" onClick={onRefresh}>
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          ) : null}
        </div>
      ) : null}
      {!loading && !error && rows.length === 0 ? (
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.knowledge.agentScopeEmpty" })}
        </p>
      ) : null}
      <div className="grid max-h-72 gap-1 overflow-y-auto">
        {rows.map((row) => (
          <label
            key={row.id}
            className={cn(
              "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-ui-base",
              row.available ? "hover:bg-menu-hover" : "text-foreground-subtlest",
            )}
          >
            <Checkbox
              checked={selected.has(row.id)}
              disabled={disabled}
              onCheckedChange={() => onChange(toggleKnowledgeBase(value, row.id))}
              aria-label={row.name}
              data-testid={`composer-knowledge-scope-option-${row.id}`}
            />
            <span className="min-w-0 flex-1 truncate">{row.name}</span>
            {!row.available ? (
              <span className="shrink-0 text-ui-xs">
                {intl.formatMessage({ id: "knowledge.scope.unavailable" })}
              </span>
            ) : null}
          </label>
        ))}
      </div>
    </div>
  );
}
