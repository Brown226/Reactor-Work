/**
 * 「账户」分区的**钱包**页：可用额度 + 额度流水。
 *
 * 为什么需要它：积分/额度是这套部署里唯一能约束使用量的东西，但此前桌面端
 * 完全看不到余额——用户只能等到网关 402 才知道自己用超了。
 *
 * 数据源只有 `getWalletSnapshot()`（服务端 `/api/v1/billing/account` +
 * `/billing/entries`）。**没有充值功能**：本部署由管理员分配额度，用户不自行付款，
 * 所以参考图里的「充值金额 / 邀请码 / 购买礼包」整块不实现，改成只读的额度发放记录。
 *
 * 口径：
 * - 金额是十进制字符串（服务端为整数分），这里只做展示格式化，不做任何换算；
 * - `available` 与 `balance` 是服务端两个字段，原样展示，不在端上重新相减
 *   （`frozen` 的语义属于计费事务，端侧猜错就会显示一个用户无法核对的数字）。
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import type { ReactorServerBillingSnapshot } from "@zcode/services";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { AccountCardHeader, AccountEmptyNote } from "@/settings/account/accountUiParts.js";
import { SettingsGroupCard } from "@/settings/SettingsPageParts.js";
import type { IReactorServerService } from "@zcode/services";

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

export function AccountWalletPanel({
  service,
  loggedIn,
}: {
  // Web 宿主不提供企业身份服务（`useServices()` 里是 undefined），与 null 同义。
  service: IReactorServerService | null | undefined;
  loggedIn: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const [snapshot, setSnapshot] = useState<ReactorServerBillingSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    // 旧服务端没有账单能力（方法缺失）：保持 null，渲染"不可用"而不是余额 0。
    if (!service?.getWalletSnapshot) return;
    setLoading(true);
    setError(null);
    try {
      setSnapshot(await service.getWalletSnapshot());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [service]);

  useEffect(() => {
    if (loggedIn) void load();
  }, [loggedIn, load]);

  const account = snapshot?.account ?? null;
  // 发放与消耗分开看：混在一张表里时用户很难判断"这个月到底发了多少、用了多少"。
  // 不做 useMemo：`entries` 每次渲染都是新数组，缓存反而永远失效。
  const grants = (snapshot?.entries ?? []).filter((entry) => entry.entryType === "grant");
  const charges = (snapshot?.entries ?? []).filter((entry) => entry.entryType !== "grant");

  if (!service?.getWalletSnapshot) {
    return (
      <SettingsGroupCard>
        <AccountCardHeader titleId="settings.account.wallet.title" />
        <AccountEmptyNote messageId="settings.account.wallet.unsupported" />
      </SettingsGroupCard>
    );
  }

  return (
    <div className="space-y-6">
      <SettingsGroupCard>
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <div className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "settings.account.wallet.available" })}
            </div>
            {account?.periodEndAt ? (
              <div className="mt-0.5 text-ui-sm text-foreground-subtle">
                {intl.formatMessage(
                  { id: "settings.account.wallet.period" },
                  { date: formatDate(account.periodEndAt, locale) },
                )}
              </div>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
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

        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 border-b border-border px-4 py-3 text-ui-base text-destructive"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-3">
          {(
            [
              ["settings.account.wallet.balance", account?.balance],
              ["settings.account.wallet.availableLabel", account?.available],
              ["settings.account.wallet.quota", account?.quota],
            ] as const
          ).map(([labelId, value]) => (
            <div key={labelId} className="min-w-0">
              <div className="truncate text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: labelId })}
              </div>
              <div className="mt-1 font-mono text-ui-lg font-semibold text-foreground">
                {value === undefined || value === null ? "—" : formatCredits(value, locale)}
              </div>
            </div>
          ))}
        </div>

        <AccountEmptyNote messageId="settings.account.wallet.hint" />
      </SettingsGroupCard>

      {/* 额度发放：只读。本部署由管理员分配，用户不能自助充值。 */}
      <SettingsGroupCard>
        <AccountCardHeader titleId="settings.account.wallet.grantsTitle" />
        {grants.length === 0 ? (
          <AccountEmptyNote messageId="settings.account.wallet.grantsEmpty" />
        ) : (
          <ul className="divide-y divide-border">
            {grants.slice(0, 20).map((entry) => (
              <li key={entry.id} className="flex items-center gap-3 px-4 py-2.5 text-ui-base">
                <span className="min-w-0 flex-1 truncate text-foreground">
                  {entry.itemName ??
                    intl.formatMessage({ id: "settings.account.wallet.entry.grant" })}
                </span>
                <span className="shrink-0 text-ui-sm text-foreground-subtle">
                  {formatDate(entry.occurredAt, locale)}
                </span>
                <span className="w-28 shrink-0 text-right font-mono tabular-nums text-foreground">
                  {formatCredits(entry.creditDelta, locale)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SettingsGroupCard>

      {/* 额度消耗：charge / refund，按时间倒序（服务端已排好）。 */}
      <SettingsGroupCard>
        <AccountCardHeader titleId="settings.account.wallet.chargesTitle" />
        {charges.length === 0 ? (
          <AccountEmptyNote messageId="settings.account.wallet.chargesEmpty" />
        ) : (
          <ul className="divide-y divide-border">
            {charges.slice(0, 50).map((entry) => {
              const labelId = entryTypeLabelId(entry.entryType);
              return (
                <li key={entry.id} className="flex items-center gap-3 px-4 py-2.5 text-ui-base">
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {entry.itemName ??
                      (labelId ? intl.formatMessage({ id: labelId }) : entry.entryType)}
                  </span>
                  <span className="shrink-0 text-ui-sm text-foreground-subtle">
                    {formatDate(entry.occurredAt, locale)}
                  </span>
                  <span className="w-28 shrink-0 text-right font-mono tabular-nums text-foreground">
                    {formatCredits(entry.creditDelta, locale)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsGroupCard>
    </div>
  );
}
