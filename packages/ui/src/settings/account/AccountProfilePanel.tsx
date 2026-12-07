/**
 * 「账户」分区：一张卡讲完「我是谁、怎么改我」。
 *
 * 只保留用户能操作/核对的事：头像、昵称、邮箱、修改密码、企业模型、退出。
 * 连接地址、组织范围、权限说明不再放这里——账户页是自助资料页，不是排障面板。
 *
 * 昵称/邮箱走 `updateProfile`（Server-V2 的 PATCH /api/v1/me）；旧服务端没有
 * 该能力时 `canUpdateProfile=false`，只展示不可编辑的值。
 */
import { Building2, Loader2, LogOut, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { ReactorServerStatus } from "@zcode/services";
import { REACTOR_SERVER_PROVIDER_NAME } from "@zcode/services";
import {
  TID_REACTOR_SERVER_LOGOUT,
  TID_REACTOR_SERVER_SYNC_MODELS,
} from "@zcode/shared/test-ids";
import { Avatar, AvatarFallback } from "@/components/ui/avatar.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatModelDisplayId } from "@/lib/providerSettingsFormTypes.js";
import { PasswordInput } from "@/settings/account/PasswordInput.js";
import { isStrongPassword } from "@/settings/account/passwordStrength.js";
import { SettingsGroupCard } from "@/settings/SettingsPageParts.js";
import type { ReactorServerAction } from "@/hooks/useReactorServer.js";

/** 模型清单最多平铺多少个条目，超出的用「等 N 个」概括，避免长列表把设置页撑开。 */
const MODEL_CHIP_LIMIT = 12;

/** 单行「标签 + 值 + 修改」：点修改原地展开输入框，保存成功后回到只读。 */
function EditableProfileRow({
  label,
  value,
  placeholder,
  editLabel,
  type = "text",
  editable,
  onSave,
}: {
  label: string;
  value: string;
  placeholder: string;
  editLabel: string;
  type?: "text" | "email";
  editable: boolean;
  onSave: (next: string) => Promise<boolean>;
}) {
  const { intl } = useZCodeIntl();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 保存成功后 status.user 刷新，输入框跟着回到新值；编辑中不覆盖用户正在输入的内容。
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [editing, value]);

  const start = () => {
    setDraft(value);
    setError(null);
    setEditing(true);
  };

  const submit = async () => {
    const next = draft.trim();
    if (!next) {
      setError(
        intl.formatMessage({
          id:
            type === "email"
              ? "settings.account.profile.emailRequired"
              : "settings.account.profile.nameRequired",
        }),
      );
      return;
    }
    if (next === value) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError(null);
    const ok = await onSave(next);
    setSaving(false);
    if (ok) {
      setEditing(false);
    } else {
      setError(intl.formatMessage({ id: "settings.account.profile.saveFailed" }));
    }
  };

  return (
    <div className="border-t border-border px-4 py-4">
      <div className="text-ui-sm text-foreground-subtle">{label}</div>
      {editing ? (
        <div className="mt-2 max-w-lg space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              autoFocus
              type={type}
              className="min-w-0 flex-1"
              value={draft}
              disabled={saving}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void submit();
                if (event.key === "Escape") setEditing(false);
              }}
            />
            <Button type="button" size="sm" disabled={saving} onClick={() => void submit()}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {intl.formatMessage({ id: "settings.account.profile.save" })}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => setEditing(false)}
            >
              {intl.formatMessage({ id: "settings.account.profile.cancel" })}
            </Button>
          </div>
          {error ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <span className="break-all text-ui-base text-foreground">
            {value || <span className="text-foreground-subtle">{placeholder}</span>}
          </span>
          {editable ? (
            <button
              type="button"
              className="text-ui-sm font-medium text-primary hover:underline"
              onClick={start}
            >
              {editLabel}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** 修改密码行：密码会话内嵌表单，OAuth 会话退化为「前往网页」按钮。 */
function ChangePasswordRow({
  busy,
  error,
  onChangePassword,
  openChangePasswordPage,
}: {
  busy: boolean;
  error: string | null;
  onChangePassword: (oldPassword: string, newPassword: string) => Promise<boolean>;
  openChangePasswordPage?: (() => Promise<boolean>) | null;
}) {
  const { intl } = useZCodeIntl();
  const [open, setOpen] = useState(false);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const reset = useCallback(() => {
    setOldPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setLocalError(null);
  }, []);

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
    const ok = await onChangePassword(oldPassword, newPassword);
    // 成功后收起并清空：留着上一次的输入会让下一个人（或下次修改）看到旧内容。
    if (ok) {
      reset();
      setOpen(false);
    }
  }, [oldPassword, newPassword, confirmPassword, intl, onChangePassword, reset]);

  const shownError = localError ?? error;

  return (
    <div className="border-t border-border px-4 py-4">
      <div className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.account.security.changePassword" })}
      </div>
      {openChangePasswordPage ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <span className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.account.security.changePasswordWebHint" })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="account-change-password-web"
            disabled={busy}
            onClick={() => void openChangePasswordPage()}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {intl.formatMessage({ id: "settings.account.security.changePasswordWeb" })}
          </Button>
        </div>
      ) : open ? (
        <div className="mt-2 max-w-lg space-y-3">
          <PasswordInput
            autoComplete="current-password"
            placeholder={intl.formatMessage({ id: "settings.account.password.old" })}
            value={oldPassword}
            onChange={setOldPassword}
            disabled={busy}
          />
          <PasswordInput
            autoComplete="new-password"
            placeholder={intl.formatMessage({ id: "settings.account.password.new" })}
            value={newPassword}
            onChange={setNewPassword}
            disabled={busy}
          />
          <PasswordInput
            autoComplete="new-password"
            placeholder={intl.formatMessage({ id: "settings.account.password.confirm" })}
            value={confirmPassword}
            onChange={setConfirmPassword}
            disabled={busy}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submit();
            }}
          />
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.account.password.ruleHint" })}
          </p>
          {shownError ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {shownError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              {intl.formatMessage({ id: "settings.account.profile.cancel" })}
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={() => void submit()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {intl.formatMessage({ id: "settings.account.password.submit" })}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <span className="text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "settings.account.security.changePasswordHint" })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="account-change-password-toggle"
            onClick={() => {
              setOpen(true);
              setLocalError(null);
            }}
          >
            {intl.formatMessage({ id: "settings.account.security.expand" })}
          </Button>
        </div>
      )}
    </div>
  );
}

export function AccountProfilePanel({
  status,
  busy,
  canUpdateProfile,
  onUpdateProfile,
  onSyncModels,
  onLogout,
  onChangePassword,
  openChangePasswordPage,
}: {
  status: ReactorServerStatus;
  busy: ReactorServerAction | null;
  canUpdateProfile: boolean;
  onUpdateProfile: (input: { name?: string; email?: string }) => Promise<boolean>;
  onSyncModels: () => void;
  onLogout: () => void;
  onChangePassword: (oldPassword: string, newPassword: string) => Promise<boolean>;
  openChangePasswordPage?: (() => Promise<boolean>) | null;
}) {
  const { intl } = useZCodeIntl();
  const isBusy = busy !== null;
  const user = status.user;

  const models = status.models ?? [];
  const visibleModels = models.slice(0, MODEL_CHIP_LIMIT);
  const hiddenModelCount = models.length - visibleModels.length;
  const avatarText = (user?.name ?? user?.uid ?? "?").trim().charAt(0).toUpperCase() || "?";
  const email = user?.email?.trim() ?? "";

  return (
    <div className="space-y-6">
      <SettingsGroupCard>
        {/* 身份头：头像 + 昵称 + 部门。「我是谁」先于「我能改什么」。 */}
        <div className="flex items-center gap-4 px-4 py-5">
          <Avatar size="lg" className="size-14">
            <AvatarFallback className="text-ui-lg">{avatarText}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="truncate text-ui-lg font-semibold text-foreground">
              {user?.name ?? "—"}
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-ui-sm text-foreground-subtle">
              <Building2 className="size-3.5 shrink-0" />
              <span className="truncate">
                {user?.deptPath?.trim() ||
                  intl.formatMessage({ id: "settings.account.identity.deptNone" })}
              </span>
            </div>
          </div>
        </div>

        <EditableProfileRow
          label={intl.formatMessage({ id: "settings.account.profile.nickname" })}
          value={user?.name ?? ""}
          placeholder={intl.formatMessage({ id: "settings.account.profile.nameRequired" })}
          editLabel={intl.formatMessage({ id: "settings.account.profile.edit" })}
          editable={canUpdateProfile}
          onSave={(name) => onUpdateProfile({ name })}
        />

        <EditableProfileRow
          label={intl.formatMessage({ id: "settings.account.profile.email" })}
          value={email}
          placeholder={intl.formatMessage({ id: "settings.account.profile.emailNone" })}
          editLabel={intl.formatMessage({ id: "settings.account.profile.edit" })}
          type="email"
          editable={canUpdateProfile}
          onSave={(nextEmail) => onUpdateProfile({ email: nextEmail })}
        />

        <ChangePasswordRow
          busy={busy === "changePassword"}
          error={status.lastError}
          onChangePassword={onChangePassword}
          // 密码会话走 V2 的 /auth/change-password，可在桌面内完成；只有 OAuth 会话才跳网页。
          openChangePasswordPage={status.loginMode === "password" ? null : openChangePasswordPage}
        />

        <div className="border-t border-border px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.account.models.title" })}
              </div>
              {visibleModels.length > 0 ? (
                <div className="mt-0.5 text-ui-sm text-foreground-subtle">
                  {intl.formatMessage(
                    { id: "settings.account.models.synced" },
                    { count: models.length, provider: REACTOR_SERVER_PROVIDER_NAME },
                  )}
                </div>
              ) : null}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={TID_REACTOR_SERVER_SYNC_MODELS}
              disabled={isBusy}
              onClick={onSyncModels}
            >
              {busy === "syncModels" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <>
                  <RefreshCw className="size-4" />
                  {intl.formatMessage({ id: "settings.reactorServer.refreshModels" })}
                </>
              )}
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {visibleModels.length === 0 ? (
              <p className="text-ui-base text-foreground-subtle">
                {intl.formatMessage({ id: "settings.reactorServer.modelsEmpty" })}
              </p>
            ) : (
              <>
                {visibleModels.map((modelId) => (
                  <span
                    key={modelId}
                    title={modelId}
                    className="rounded-md bg-surface px-2 py-0.5 font-mono text-ui-base text-foreground-subtle"
                  >
                    {formatModelDisplayId(modelId)}
                  </span>
                ))}
                {hiddenModelCount > 0 ? (
                  <span className="px-1 py-0.5 text-ui-base text-foreground-subtle">
                    {intl.formatMessage(
                      { id: "settings.reactorServer.modelsMore" },
                      { count: hiddenModelCount },
                    )}
                  </span>
                ) : null}
              </>
            )}
          </div>
        </div>
      </SettingsGroupCard>

      <div className="flex items-center justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid={TID_REACTOR_SERVER_LOGOUT}
          disabled={isBusy}
          onClick={onLogout}
        >
          {busy === "logout" ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <>
              <LogOut className="size-4" />
              {intl.formatMessage({ id: "settings.reactorServer.logout" })}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
