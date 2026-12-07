/**
 * 「钱包」设置分区：额度余额、发放记录、消耗明细、我的申请。
 *
 * 独立成页（而不是账户页里的一个 tab）：额度是会被反复查看的运行数据，
 * 账户资料是低频自助编辑，两者混在一页会让「我还有多少钱」每次都要多点一次。
 *
 * 数据源只有 `getWalletSnapshot()`（服务端 `/api/v1/billing/account` +
 * `/billing/entries`）与 `listCreditRequests()`。用户不能自助充值：额度由管理员
 * 分配，不足时提交申请，管理员在管理台审批（`/billing/credit-requests`）。
 *
 * 口径：
 * - 金额是十进制字符串（服务端为整数分），这里只做展示格式化，不做任何换算；
 * - `available` 与 `balance` 是服务端两个字段，原样展示，不在端上重新相减
 *   （`frozen` 的语义属于计费事务，端侧猜错就会显示一个用户无法核对的数字）。
 */
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Inbox, Loader2, RefreshCw, Send } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type {
  IReactorServerService,
  ReactorServerBillingSnapshot,
  ReactorServerCreditRequest,
} from "@zcode/services";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { SegmentedTabs } from "@/components/ui/segmented-tabs.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useReactorServer } from "@/hooks/useReactorServer.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ReactorServerLoginForm } from "@/login/ReactorServerLoginForm.js";
import { SettingsGroupCard } from "@/settings/SettingsPageParts.js";

type WalletTab = "overview" | "grants" | "charges" | "requests";
type ChargeRange = "24h" | "7d" | "30d" | "all";

/** 额度展示：整数部分加千分位，保留服务端给的两位小数。 */
function formatCredits(value: string, locale: string): string {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return value;
  try {
    return new Intl.NumberFormat(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(numeric);
  } catch {
    return value;
  }
}

function formatDate(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return iso;
  }
}

/** 流水类型 → 文案 id。未知类型原样显示 `entryType`，不硬猜成"消耗"。 */
function entryTypeLabelId(entryType: string): string | null {
  switch (entryType) {
    case "grant":
      return "settings.account.wallet.entry.grant";
    case "charge":
      return "settings.account.wallet.entry.charge";
    case "refund":
      return "settings.account.wallet.entry.refund";
    default:
      return null;
  }
}

function isPositiveDelta(value: string): boolean {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0;
}

function WalletEmpty({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-14 text-ui-sm text-foreground-subtle">
      <Inbox className="size-8 text-foreground-subtlest" />
      <span>{message}</span>
    </div>
  );
}

function StatusBadge({ status }: { status: ReactorServerCreditRequest["status"] }) {
  const { intl } = useZCodeIntl();
  const className =
    status === "approved"
      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
      : status === "rejected"
        ? "border-destructive/30 bg-destructive/10 text-destructive"
        : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400";
  return (
    <span className={`shrink-0 rounded-md border px-2 py-0.5 text-ui-xs font-medium ${className}`}>
      {intl.formatMessage({ id: `settings.account.wallet.requestStatus.${status}` })}
    </span>
  );
}

function WalletPanel({ service }: { service: IReactorServerService | null | undefined }) {
  const { intl, locale } = useZCodeIntl();
  const [activeTab, setActiveTab] = useState<WalletTab>("overview");
  const [range, setRange] = useState<ChargeRange>("all");
  const [snapshot, setSnapshot] = useState<ReactorServerBillingSnapshot | null>(null);
  const [requests, setRequests] = useState<readonly ReactorServerCreditRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requestAmount, setRequestAmount] = useState("");
  const [requestReason, setRequestReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [requestMessage, setRequestMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const canRequest = Boolean(service?.submitCreditRequest);

  const load = useCallback(async () => {
    if (!service?.getWalletSnapshot) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setSnapshot(await service.getWalletSnapshot());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
    // 申请记录是钱包的附加信息：读取失败不覆盖余额主视图的错误态。
    if (service.listCreditRequests) {
      try {
        setRequests(await service.listCreditRequests());
      } catch {
        // 保持上一次申请列表。
      }
    }
  }, [service]);

  useEffect(() => {
    void load();
  }, [load]);

  const submitRequest = async () => {
    if (!service?.submitCreditRequest) return;
    const amount = requestAmount.trim();
    if (!/^\d{1,13}(\.\d{1,6})?$/.test(amount) || Number(amount) <= 0) {
      setRequestMessage({
        kind: "error",
        text: intl.formatMessage({ id: "settings.account.wallet.requestInvalidAmount" }),
      });
      return;
    }
    const reason = requestReason.trim();
    if (!reason) {
      setRequestMessage({
        kind: "error",
        text: intl.formatMessage({ id: "settings.account.wallet.requestReasonRequired" }),
      });
      return;
    }
    setSubmitting(true);
    setRequestMessage(null);
    try {
      await service.submitCreditRequest({ amount, reason });
      setRequestAmount("");
      setRequestReason("");
      setRequestMessage({
        kind: "ok",
        text: intl.formatMessage({ id: "settings.account.wallet.requestCreated" }),
      });
      await load();
    } catch (cause) {
      setRequestMessage({
        kind: "error",
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const account = snapshot?.account ?? null;
  const entries = snapshot?.entries ?? [];
  // 发放与消耗分开看：混在一张表里时用户很难判断"这个月到底发了多少、用了多少"。
  const grants = entries.filter((entry) => entry.entryType === "grant");
  const cutoffMs =
    range === "all"
      ? null
      : Date.now() -
        (range === "24h" ? 24 : range === "7d" ? 24 * 7 : 24 * 30) * 60 * 60 * 1000;
  const charges = entries.filter(
    (entry) =>
      entry.entryType !== "grant" &&
      (cutoffMs === null || new Date(entry.occurredAt).getTime() >= cutoffMs),
  );

  const tabItems = [
    { value: "overview" as const, label: intl.formatMessage({ id: "settings.wallet.tab.overview" }) },
    { value: "grants" as const, label: intl.formatMessage({ id: "settings.wallet.tab.grants" }) },
    { value: "charges" as const, label: intl.formatMessage({ id: "settings.wallet.tab.charges" }) },
    {
      value: "requests" as const,
      label: intl.formatMessage({ id: "settings.wallet.tab.requests" }),
    },
  ];
  const rangeItems = [
    { value: "24h" as const, label: intl.formatMessage({ id: "settings.wallet.range.24h" }) },
    { value: "7d" as const, label: intl.formatMessage({ id: "settings.wallet.range.7d" }) },
    { value: "30d" as const, label: intl.formatMessage({ id: "settings.wallet.range.30d" }) },
    { value: "all" as const, label: intl.formatMessage({ id: "settings.wallet.range.all" }) },
  ];

  if (!service?.getWalletSnapshot) {
    return (
      <SettingsGroupCard>
        <WalletEmpty message={intl.formatMessage({ id: "settings.account.wallet.unsupported" })} />
      </SettingsGroupCard>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          items={tabItems}
          value={activeTab}
          onValueChange={setActiveTab}
          ariaLabel={intl.formatMessage({ id: "settings.wallet.tab.ariaLabel" })}
        />
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-ui-base text-destructive"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      ) : null}

      {activeTab === "overview" ? (
        <>
          <SettingsGroupCard>
            <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
              <div className="min-w-0">
                <div className="text-ui-base font-medium text-foreground">
                  {intl.formatMessage({ id: "settings.account.wallet.available" })}
                </div>
                <div className="mt-3 flex flex-wrap items-baseline gap-1.5">
                  <span className="font-mono text-3xl font-semibold tabular-nums text-foreground">
                    {loading && !account
                      ? "—"
                      : account
                        ? formatCredits(account.available, locale)
                        : "—"}
                  </span>
                  <span className="text-ui-base text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.wallet.unit" })}
                  </span>
                </div>
                {account?.periodEndAt ? (
                  <div className="mt-1 text-ui-sm text-foreground-subtle">
                    {intl.formatMessage(
                      { id: "settings.account.wallet.period" },
                      { date: formatDate(account.periodEndAt, locale) },
                    )}
                  </div>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={loading}
                onClick={() => void load()}
              >
                {loading ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <>
                    <RefreshCw className="size-4" />
                    {intl.formatMessage({ id: "settings.account.wallet.refresh" })}
                  </>
                )}
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-2">
              {(
                [
                  ["settings.account.wallet.balance", account?.balance],
                  ["settings.account.wallet.quota", account?.quota],
                  ...(account && Number(account.frozen) > 0
                    ? [["settings.wallet.frozen", account.frozen] as const]
                    : []),
                ] as const
              ).map(([labelId, value]) => (
                <div key={labelId} className="rounded-xl bg-surface px-4 py-3">
                  <div className="truncate text-ui-sm text-foreground-subtle">
                    {intl.formatMessage({ id: labelId })}
                  </div>
                  <div className="mt-1 font-mono text-ui-lg font-semibold tabular-nums text-foreground">
                    {value === undefined || value === null ? "—" : formatCredits(value, locale)}
                  </div>
                </div>
              ))}
            </div>

            <div className="border-t border-border px-4 py-3 text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.account.wallet.hint" })}
            </div>
          </SettingsGroupCard>

          {canRequest ? (
            <SettingsGroupCard>
              <div className="border-b border-border px-4 py-3">
                <div className="text-ui-base font-medium text-foreground">
                  {intl.formatMessage({ id: "settings.account.wallet.requestTitle" })}
                </div>
                <div className="mt-0.5 text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.account.wallet.requestHint" })}
                </div>
              </div>
              <div className="space-y-3 px-4 py-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1.5 text-ui-sm text-foreground-subtle">
                    <span>{intl.formatMessage({ id: "settings.account.wallet.requestAmount" })}</span>
                    <Input
                      inputMode="decimal"
                      placeholder={intl.formatMessage({
                        id: "settings.account.wallet.requestAmountPlaceholder",
                      })}
                      value={requestAmount}
                      onChange={(event) => setRequestAmount(event.target.value)}
                    />
                  </label>
                  <label className="space-y-1.5 text-ui-sm text-foreground-subtle">
                    <span>{intl.formatMessage({ id: "settings.account.wallet.requestReason" })}</span>
                    <Textarea
                      rows={2}
                      maxLength={500}
                      placeholder={intl.formatMessage({
                        id: "settings.account.wallet.requestReasonPlaceholder",
                      })}
                      value={requestReason}
                      onChange={(event) => setRequestReason(event.target.value)}
                    />
                  </label>
                </div>
                {requestMessage ? (
                  <p
                    role={requestMessage.kind === "error" ? "alert" : "status"}
                    className={
                      requestMessage.kind === "error"
                        ? "text-ui-sm text-destructive"
                        : "text-ui-sm text-foreground-subtle"
                    }
                  >
                    {requestMessage.text}
                  </p>
                ) : null}
                <Button type="button" disabled={submitting} onClick={() => void submitRequest()}>
                  {submitting ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                  {intl.formatMessage({ id: "settings.account.wallet.requestSubmit" })}
                </Button>
              </div>
            </SettingsGroupCard>
          ) : null}
        </>
      ) : null}

      {activeTab === "grants" ? (
        <SettingsGroupCard>
          <div className="border-b border-border px-4 py-3 text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "settings.account.wallet.grantsTitle" })}
          </div>
          {grants.length === 0 ? (
            <WalletEmpty message={intl.formatMessage({ id: "settings.wallet.emptyGrants" })} />
          ) : (
            <ul className="divide-y divide-border">
              {grants.slice(0, 50).map((entry) => (
                <li key={entry.id} className="flex items-center gap-3 px-4 py-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface text-emerald-600 dark:text-emerald-400">
                    <ArrowDownLeft className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-ui-base text-foreground">
                      {entry.itemName ??
                        intl.formatMessage({ id: "settings.account.wallet.entry.grant" })}
                    </div>
                    <div className="text-ui-sm text-foreground-subtle">
                      {formatDate(entry.occurredAt, locale)}
                    </div>
                  </div>
                  <div className="shrink-0 font-mono text-ui-base tabular-nums text-foreground">
                    {isPositiveDelta(entry.creditDelta) ? "+" : ""}
                    {formatCredits(entry.creditDelta, locale)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SettingsGroupCard>
      ) : null}

      {activeTab === "charges" ? (
        <SettingsGroupCard>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "settings.account.wallet.chargesTitle" })}
            </div>
            <SegmentedTabs
              items={rangeItems}
              value={range}
              onValueChange={setRange}
              ariaLabel={intl.formatMessage({ id: "settings.wallet.range.ariaLabel" })}
            />
          </div>
          {charges.length === 0 ? (
            <WalletEmpty message={intl.formatMessage({ id: "settings.wallet.emptyCharges" })} />
          ) : (
            <ul className="divide-y divide-border">
              {charges.slice(0, 50).map((entry) => {
                const labelId = entryTypeLabelId(entry.entryType);
                return (
                  <li key={entry.id} className="flex items-center gap-3 px-4 py-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface text-foreground-subtle">
                      <ArrowUpRight className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui-base text-foreground">
                        {entry.itemName ??
                          (labelId ? intl.formatMessage({ id: labelId }) : entry.entryType)}
                      </div>
                      <div className="text-ui-sm text-foreground-subtle">
                        {formatDate(entry.occurredAt, locale)}
                      </div>
                    </div>
                    <div
                      className={`shrink-0 font-mono text-ui-base tabular-nums ${
                        isPositiveDelta(entry.creditDelta)
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-foreground"
                      }`}
                    >
                      {formatCredits(entry.creditDelta, locale)}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {snapshot && snapshot.total > snapshot.entries.length ? (
            <div className="border-t border-border px-4 py-2 text-ui-sm text-foreground-subtle">
              {intl.formatMessage(
                { id: "settings.wallet.entriesLimited" },
                { count: snapshot.entries.length },
              )}
            </div>
          ) : null}
        </SettingsGroupCard>
      ) : null}

      {activeTab === "requests" ? (
        <SettingsGroupCard>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "settings.account.wallet.requestsTitle" })}
            </div>
            {canRequest ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setActiveTab("overview")}
              >
                {intl.formatMessage({ id: "settings.wallet.requestNew" })}
              </Button>
            ) : null}
          </div>
          {requests.length === 0 ? (
            <WalletEmpty message={intl.formatMessage({ id: "settings.wallet.emptyRequests" })} />
          ) : (
            <ul className="divide-y divide-border">
              {requests.slice(0, 50).map((request) => (
                <li key={request.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 break-words text-ui-base text-foreground">
                        {request.reason}
                      </span>
                      <StatusBadge status={request.status} />
                    </div>
                    <div className="mt-1 text-ui-sm text-foreground-subtle">
                      {formatDate(request.requestedAt, locale)}
                      {request.reviewNote ? ` · ${request.reviewNote}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-mono text-ui-base tabular-nums text-foreground">
                      {formatCredits(request.amount, locale)}
                    </div>
                    <div className="text-ui-xs text-foreground-subtle">
                      {intl.formatMessage({ id: "settings.wallet.unit" })}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SettingsGroupCard>
      ) : null}
    </div>
  );
}

export function WalletSection() {
  const { intl } = useZCodeIntl();
  const { status, loading } = useReactorServer();
  const { reactorServerService } = useServices();

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-6 text-ui-base text-foreground-subtle">
        <Loader2 className="size-4 animate-spin" />
        {intl.formatMessage({ id: "settings.account.status.loading" })}
      </div>
    );
  }

  if (!status?.loggedIn) {
    return <ReactorServerLoginForm variant="settings" />;
  }

  return <WalletPanel service={reactorServerService} />;
}
