/**
 * 强制修改初始密码（阻断式门禁）。
 *
 * 为什么必须是阻断式，而不是一条可忽略的提示：
 *   初始密码是「用户名@123」这种**可预测值**（同事知道账号就能算出密码），
 *   留着它等于账号半公开。只有"不改就不让用"才能保证每个人都至少改过一次；
 *   提示条/横幅会被用户习惯性点掉，实测拦不住人。
 *
 * 为什么自绘而不用通用 Dialog：这里必须同时禁掉 **ESC、点遮罩、关闭按钮** 三条退出路径，
 * 而通用 Dialog 的 `onOpenChange` 语义是"用户可取消"，与需求正好相反。
 *
 * 为什么账号单独成行而不写进提示语：初始密码 = 账号@123，用户得先认出「是哪个账号」，
 * 所以账号必须显示 users.login_name（如 gaosj）。早先这里贴的是 user.uid（UUID），
 * 对用户毫无意义；回落到姓名，绝不回落到 uid。
 *
 * 视觉上把「阻断」做成可读的状态而不是压迫感：琥珀色锁徽标 + 账号卡片 + 实时强度条，
 * 让用户一眼知道要做什么、还差哪几条，而不是面对一个只剩红色报错的表单。
 *
 * 本组件不持有任何服务状态：登录态与改密动作都由 host 侧 `IReactorServerService` 负责
 * （经 `useReactorServer` 传入），这里只做表单与校验。
 */
import { Check, Circle, Loader2, LockKeyhole, ShieldCheck, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { ReactorServerUserInfo } from "@zcode/services";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PasswordInput } from "@/settings/account/PasswordInput.js";
import { PASSWORD_RULES, isStrongPassword } from "@/settings/account/passwordStrength.js";

/** 强度条的段数与规则数一致：几条规则就有几段，避免「五段但只有四条要求」。 */
const STRENGTH_SEGMENTS = PASSWORD_RULES.map((_, index) => index);

export function ForcePasswordChangeDialog({
  user,
  busy,
  error,
  onChangePassword,
}: {
  user: ReactorServerUserInfo;
  /** 是否正在执行改密（父级 busy 态），用于禁用按钮防重复提交。 */
  busy: boolean;
  /** 上一次失败的提示（父级 error）；null 表示无。 */
  error: string | null;
  onChangePassword: (oldPassword: string, newPassword: string) => Promise<boolean>;
}) {
  const { intl } = useZCodeIntl();
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  // 每次弹出都是全新开始：不保留上一次输入，也不保留上一次的报错
  // （否则用户改成功后再次被要求改时，会看到上一条已无关的错误）。
  useEffect(() => {
    setOldPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setLocalError(null);
  }, [user.uid]);

  const submit = useCallback(async () => {
    setLocalError(null);
    if (!oldPassword) {
      setLocalError(intl.formatMessage({ id: "settings.account.password.error.oldRequired" }));
      return;
    }
    if (!isStrongPassword(newPassword)) {
      setLocalError(intl.formatMessage({ id: "settings.account.password.error.weak" }));
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError(intl.formatMessage({ id: "settings.account.password.error.mismatch" }));
      return;
    }
    if (newPassword === oldPassword) {
      setLocalError(intl.formatMessage({ id: "settings.account.password.error.sameAsOld" }));
      return;
    }
    await onChangePassword(oldPassword, newPassword);
  }, [oldPassword, newPassword, confirmPassword, intl, onChangePassword]);

  const shownError = localError ?? error;
  // 账号优先，其次姓名；两者都没有就不显示这一行（绝不把 uid 的 UUID 露给用户）。
  const account = user.loginName?.trim() || user.name.trim();

  const passed = PASSWORD_RULES.filter((rule) => rule.test(newPassword)).length;
  const totalRules = PASSWORD_RULES.length;
  const strengthTone =
    passed === totalRules
      ? "bg-emerald-500"
      : passed >= totalRules - 1
        ? "bg-amber-500"
        : "bg-rose-500";
  const strengthLabel =
    passed === totalRules
      ? intl.formatMessage({ id: "settings.account.password.strength.strong" })
      : passed >= totalRules - 1
        ? intl.formatMessage({ id: "settings.account.password.strength.fair" })
        : intl.formatMessage({ id: "settings.account.password.strength.weak" });
  // 只在用户开始输入确认框之后才提示不一致，避免刚打开表单就满屏红字。
  const confirmMismatch = confirmPassword.length > 0 && confirmPassword !== newPassword;

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-md"
      data-testid="force-password-change"
      // 阻断式：不响应 ESC / 点遮罩（根本不给关闭入口），只能改成功或退出登录。
      role="dialog"
      aria-modal="true"
      aria-labelledby="force-password-change-title"
    >
      <div className="relative w-full max-w-[460px] overflow-hidden rounded-3xl border border-border/80 bg-popover text-foreground shadow-[0_32px_80px_-28px_rgba(0,0,0,0.75)]">
        {/* 顶部高光与琥珀色光晕：把注意力引到标题，而不是让整块面板发灰。 */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-400/70 to-transparent"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -top-24 left-1/2 size-48 -translate-x-1/2 rounded-full bg-amber-400/10 blur-3xl"
          aria-hidden="true"
        />

        <div className="relative p-6">
          <header className="flex items-start gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400/25 to-orange-500/10 text-amber-600 ring-1 ring-amber-500/25 dark:text-amber-400">
              <LockKeyhole className="size-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="force-password-change-title"
                  className="text-ui-lg font-semibold tracking-tight text-foreground"
                >
                  {intl.formatMessage({ id: "settings.account.password.forceTitle" })}
                </h2>
                <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-amber-500/20 dark:text-amber-300">
                  {intl.formatMessage({ id: "settings.account.password.forceBadge" })}
                </span>
              </div>
            </div>
          </header>

          {account ? (
            <div className="mt-5 flex items-center gap-3 rounded-2xl border border-border/70 bg-muted/40 px-3.5 py-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/5 text-ui-sm font-semibold uppercase text-foreground-subtle ring-1 ring-border/60">
                {account.slice(0, 1)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] text-foreground-subtlest">
                  {intl.formatMessage({ id: "settings.account.password.accountLabel" })}
                </p>
                <p
                  className="min-w-0 truncate text-ui-sm font-medium text-foreground"
                  data-testid="force-password-change-account"
                >
                  {account}
                </p>
              </div>
            </div>
          ) : null}

          <div className="mt-5 space-y-3.5">
            <label className="block">
              <span className="mb-1.5 block text-ui-caption font-medium text-foreground-subtle">
                {intl.formatMessage({ id: "settings.account.password.old" })}
              </span>
              <PasswordInput
                className="h-10 rounded-xl"
                autoComplete="current-password"
                value={oldPassword}
                onChange={setOldPassword}
                disabled={busy}
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-ui-caption font-medium text-foreground-subtle">
                {intl.formatMessage({ id: "settings.account.password.new" })}
              </span>
              <PasswordInput
                className="h-10 rounded-xl"
                autoComplete="new-password"
                value={newPassword}
                onChange={setNewPassword}
                disabled={busy}
              />
              {/* 强度条只在开始输入后出现：空表单不该先给一个「弱」的结论。 */}
              {newPassword.length > 0 ? (
                <span className="mt-2 flex items-center gap-2">
                  <span className="flex h-1 flex-1 gap-1">
                    {STRENGTH_SEGMENTS.map((index) => (
                      <span
                        key={index}
                        className={cn(
                          "h-full flex-1 rounded-full transition-colors",
                          index < passed ? strengthTone : "bg-muted",
                        )}
                      />
                    ))}
                  </span>
                  <span className="shrink-0 text-[11px] text-foreground-subtlest">
                    {intl.formatMessage(
                      { id: "settings.account.password.strength" },
                      { level: strengthLabel },
                    )}
                  </span>
                </span>
              ) : null}
            </label>

            <label className="block">
              <span className="mb-1.5 block text-ui-caption font-medium text-foreground-subtle">
                {intl.formatMessage({ id: "settings.account.password.confirm" })}
              </span>
              <PasswordInput
                className="h-10 rounded-xl"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                disabled={busy}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit();
                }}
              />
              {confirmMismatch ? (
                <span className="mt-1 block text-ui-caption text-destructive">
                  {intl.formatMessage({ id: "settings.account.password.mismatchInline" })}
                </span>
              ) : null}
            </label>

            {/* 规则实时勾选：用户看得见还差哪条，比提交后才报错少一半挫败感。 */}
            <ul className="grid grid-cols-1 gap-1.5 pt-0.5 sm:grid-cols-2">
              {PASSWORD_RULES.map((rule) => {
                const ok = rule.test(newPassword);
                return (
                  <li
                    key={rule.id}
                    className={cn(
                      "flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-ui-caption transition-colors",
                      ok
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : "bg-muted/40 text-foreground-subtlest",
                    )}
                  >
                    {ok ? (
                      <Check className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Circle className="size-3 shrink-0 opacity-60" aria-hidden="true" />
                    )}
                    <span className="min-w-0">{intl.formatMessage({ id: rule.key })}</span>
                  </li>
                );
              })}
            </ul>
          </div>

          {shownError ? (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-ui-sm text-destructive"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{shownError}</span>
            </div>
          ) : null}

          <Button
            type="button"
            className="mt-5 h-10 w-full rounded-xl text-ui-sm font-medium shadow-sm"
            disabled={busy}
            onClick={() => void submit()}
          >
            {busy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="size-4" aria-hidden="true" />
            )}
            {intl.formatMessage({ id: "settings.account.password.submit" })}
          </Button>
          <p className="mt-3 text-center text-[11px] text-foreground-subtlest">
            {intl.formatMessage({ id: "settings.account.password.forceFootnote" })}
          </p>
        </div>
      </div>
    </div>
  );
}
