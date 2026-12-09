/**
 * 「账户」分区：一张卡讲完「我是谁、怎么改我」。
 *
 * 只保留用户能操作/核对的事：头像、昵称、邮箱、修改密码、企业模型、退出。
 * 连接地址、组织范围、权限说明不再放这里——账户页是自助资料页，不是排障面板。
 *
 * 昵称/邮箱走 `updateProfile`（Server-V2 的 PATCH /api/v1/me）；旧服务端没有
 * 该能力时 `canUpdateProfile=false`，只展示不可编辑的值。
 */
import {
  AtSign,
  Boxes,
  Building2,
  KeyRound,
  Loader2,
  LogOut,
  Pencil,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { ReactorServerStatus } from "@zcode/services";
import { REACTOR_SERVER_PROVIDER_NAME } from "@zcode/services";
import { TID_REACTOR_SERVER_LOGOUT, TID_REACTOR_SERVER_SYNC_MODELS } from "@zcode/shared/test-ids";
import { Avatar, AvatarFallback } from "@/components/ui/avatar.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useDevelopmentAllowed } from "@/hooks/useInterfaceMode.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatModelDisplayId } from "@/lib/providerSettingsFormTypes.js";
import { PasswordInput } from "@/settings/account/PasswordInput.js";
import { isStrongPassword } from "@/settings/account/passwordStrength.js";
import { SettingsGroupCard } from "@/settings/SettingsPageParts.js";
import type { ReactorServerAction } from "@/hooks/useReactorServer.js";

/** 模型清单最多平铺多少个条目，超出的用「等 N 个」概括，避免长列表把设置页撑开。 */
const MODEL_CHIP_LIMIT = 12;

/** 图标方块的统一外观：低对比底 + 细边，避免每行都从一段纯文字开始。 */
const ICON_TILE_CLASSNAME =
  "flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface text-foreground-subtle";

/** 卡片标题行：图标 + 标题 + 说明，供各分区复用。 */
function CardHeading({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <div className={ICON_TILE_CLASSNAME}>{icon}</div>
      <div className="min-w-0">
        <div className="text-ui-base font-semibold text-foreground">{title}</div>
        {description ? (
          <p className="mt-0.5 text-ui-sm text-foreground-subtle">{description}</p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 资料格子：图标 + 标签 + 值，点「修改」原地变输入框。
 * 两列栅格排布，比「标签一行、值一行」的竖排更紧凑，也不会整页都是文字。
 */
function InfoTile({
  icon,
  label,
  value,
  placeholder,
  editLabel,
  type = "text",
  editable,
  onSave,
}: {
  icon: ReactNode;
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
    <div className="rounded-lg border border-border/70 bg-surface/40 px-3.5 py-3">
      <div className="flex items-start gap-3">
        <div className={ICON_TILE_CLASSNAME}>{icon}</div>
        <div className="min-w-0 flex-1">
          <div className="text-ui-xs font-medium tracking-wide text-foreground-subtle uppercase">
            {label}
          </div>
          {editing ? (
            <div className="mt-2 space-y-2">
              <Input
                autoFocus
                type={type}
                className="h-8"
                value={draft}
                disabled={saving}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submit();
                  if (event.key === "Escape") setEditing(false);
                }}
              />
              <div className="flex items-center gap-2">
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
            <div className="mt-1 flex items-center gap-2">
              <span className="min-w-0 break-all text-ui-base text-foreground">
                {value || <span className="text-foreground-subtle">{placeholder}</span>}
              </span>
              {editable ? (
                <button
                  type="button"
                  aria-label={editLabel}
                  title={editLabel}
                  className="shrink-0 rounded-md p-1 text-foreground-subtle transition-colors hover:bg-surface-hover hover:text-foreground"
                  onClick={start}
                >
                  <Pencil className="size-3.5" />
                </button>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** 改密呈现方式：内联表单 / 由身份系统管理 / 跳网页。 */
type PasswordChangeMode = "inline" | "managed" | "web";

/** 修改密码：本地密码账号内嵌表单；无本地密码时说明由身份系统管理。 */
function ChangePasswordRow({
  busy,
  error,
  mode,
  onChangePassword,
  openChangePasswordPage,
}: {
  busy: boolean;
  error: string | null;
  mode: PasswordChangeMode;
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
  const canEditInline = mode === "inline";

  return (
    <div className="border-t border-border px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <CardHeading
          icon={<KeyRound className="size-4" />}
          title={intl.formatMessage({ id: "settings.account.security.changePassword" })}
          description={
            mode === "managed"
              ? intl.formatMessage({ id: "settings.account.identity.managedPassword" })
              : mode === "web"
                ? intl.formatMessage({ id: "settings.account.security.changePasswordWebHint" })
                : intl.formatMessage({ id: "settings.account.security.changePasswordHint" })
          }
        />
        {canEditInline && !open ? (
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
        ) : null}
        {mode === "web" && openChangePasswordPage ? (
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
        ) : null}
      </div>

      {canEditInline && open ? (
        <div className="mt-4 max-w-md space-y-3">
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
      ) : null}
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
  // 只有开发者账号在昵称后带一个小标识；办公账号不渲染任何标记，避免被看出区别。
  const developmentAllowed = useDevelopmentAllowed();

  const models = status.models ?? [];
  // 服务端把对话 / 向量 / 重排序分开发：后两者不在对话模型清单里，但用户需要看到
  // 自己被授权了哪些。空分组直接不渲染，避免出现「向量模型 0」这种噪音。
  const knowledgeModels = status.knowledgeModels ?? [];
  const modelGroups: {
    key: string;
    label: string;
    models: { id: string; dimension?: number }[];
  }[] = [
    {
      key: "chat",
      label: intl.formatMessage({ id: "settings.account.models.kind.chat" }),
      models: models.map((id) => ({ id })),
    },
    {
      key: "embedding",
      label: intl.formatMessage({ id: "settings.account.models.kind.embedding" }),
      models: knowledgeModels
        .filter((model) => model.kind === "embedding")
        .map((model) => ({ id: model.id, dimension: model.dimension })),
    },
    {
      key: "rerank",
      label: intl.formatMessage({ id: "settings.account.models.kind.rerank" }),
      models: knowledgeModels
        .filter((model) => model.kind === "rerank")
        .map((model) => ({ id: model.id })),
    },
  ].filter((group) => group.models.length > 0);
  const totalModelCount = modelGroups.reduce((sum, group) => sum + group.models.length, 0);
  const avatarText = (user?.name ?? user?.uid ?? "?").trim().charAt(0).toUpperCase() || "?";
  const email = user?.email?.trim() ?? "";
  const dept =
    user?.deptPath?.trim() || intl.formatMessage({ id: "settings.account.identity.deptNone" });

  return (
    <div className="space-y-6">
      <SettingsGroupCard>
        {/* 身份头：头像 + 昵称 + 归属。用一层极淡的品牌色渐变收住「我是谁」。 */}
        <div className="flex flex-wrap items-center gap-4 bg-gradient-to-br from-primary/8 via-transparent to-transparent px-5 py-6">
          <Avatar size="lg" className="size-16 ring-2 ring-primary/15">
            <AvatarFallback className="bg-primary/10 text-ui-xl font-semibold text-primary">
              {avatarText}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div className="truncate text-ui-xl font-semibold text-foreground">
                {user?.name ?? "—"}
              </div>
              {developmentAllowed === true ? (
                <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-border px-2 text-ui-xs font-medium leading-none text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.account.identity.developerBadge" })}
                </span>
              ) : null}
            </div>
            <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-ui-sm text-foreground-subtle">
              <Building2 className="size-3.5 shrink-0" />
              <span className="truncate">{dept}</span>
            </div>
          </div>
          <span className="shrink-0 rounded-full border border-border bg-card/60 px-2.5 py-1 text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.account.identity.source" })}
          </span>
        </div>

        <div className="grid gap-3 border-t border-border px-4 py-4 sm:grid-cols-2">
          <InfoTile
            icon={<Pencil className="size-4" />}
            label={intl.formatMessage({ id: "settings.account.profile.nickname" })}
            value={user?.name ?? ""}
            placeholder={intl.formatMessage({ id: "settings.account.profile.nameRequired" })}
            editLabel={intl.formatMessage({ id: "settings.account.profile.edit" })}
            editable={canUpdateProfile}
            onSave={(name) => onUpdateProfile({ name })}
          />
          <InfoTile
            icon={<AtSign className="size-4" />}
            label={intl.formatMessage({ id: "settings.account.profile.email" })}
            value={email}
            placeholder={intl.formatMessage({ id: "settings.account.profile.emailNone" })}
            editLabel={intl.formatMessage({ id: "settings.account.profile.edit" })}
            type="email"
            editable={canUpdateProfile}
            onSave={(nextEmail) => onUpdateProfile({ email: nextEmail })}
          />
        </div>

        <ChangePasswordRow
          busy={busy === "changePassword"}
          error={status.lastError}
          // hasPassword=true 本地密码内嵌改密；false 由身份系统管理；
          // undefined = 老服务端未下发，保留跳网页的兼容路径。
          mode={
            user?.hasPassword === true ? "inline" : user?.hasPassword === false ? "managed" : "web"
          }
          onChangePassword={onChangePassword}
          openChangePasswordPage={openChangePasswordPage}
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
          <CardHeading
            icon={<Boxes className="size-4" />}
            title={intl.formatMessage({ id: "settings.account.models.title" })}
            description={
              totalModelCount > 0
                ? intl.formatMessage(
                    { id: "settings.account.models.synced" },
                    { count: totalModelCount, provider: REACTOR_SERVER_PROVIDER_NAME },
                  )
                : undefined
            }
          />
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
        {totalModelCount === 0 ? (
          <div className="border-t border-border px-4 py-4">
            <p className="text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.reactorServer.modelsEmpty" })}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border border-t border-border">
            {modelGroups.map((group) => (
              <div key={group.key} className="px-4 py-3.5">
                <div className="flex items-baseline gap-2">
                  <span className="text-ui-sm font-medium text-foreground">{group.label}</span>
                  <span className="text-ui-xs text-foreground-subtle">{group.models.length}</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {group.models.slice(0, MODEL_CHIP_LIMIT).map((model) => (
                    <span
                      key={model.id}
                      title={model.id}
                      className="rounded-md border border-border/70 bg-surface/60 px-2 py-1 font-mono text-ui-sm text-foreground-subtle"
                    >
                      {formatModelDisplayId(model.id)}
                      {model.dimension ? (
                        <span className="ml-1 font-sans text-ui-xs">
                          {intl.formatMessage(
                            { id: "settings.account.models.dimension" },
                            { dimension: model.dimension },
                          )}
                        </span>
                      ) : null}
                    </span>
                  ))}
                  {group.models.length > MODEL_CHIP_LIMIT ? (
                    <span className="px-1 py-1 text-ui-sm text-foreground-subtle">
                      {intl.formatMessage(
                        { id: "settings.reactorServer.modelsMore" },
                        { count: group.models.length - MODEL_CHIP_LIMIT },
                      )}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsGroupCard>

      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="default"
          data-testid={TID_REACTOR_SERVER_LOGOUT}
          className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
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
