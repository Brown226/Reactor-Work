/**
 * 「账户」设置分区。
 *
 * 只回答「我是谁、我怎么改自己」：昵称/邮箱、密码、企业模型、退出。
 * 额度/钱包已独立成设置页的「钱包」分区（`settings/wallet/WalletSection.tsx`），
 * 组织范围与权限说明不再放在账户页——它们是管理员视角的数据，不是自助资料。
 *
 * 状态所有者没有新增：登录态与令牌走 host 侧 `IReactorServerService`
 * （`useReactorServer`）。未登录时不渲染资料卡，直接复用首启登录页共用的
 * `ReactorServerLoginForm`。
 */
import { AlertTriangle, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import {
  TID_ACCOUNT_SECTION,
  TID_REACTOR_SERVER_STATUS,
} from "@zcode/shared/test-ids";
import { useReactorServer } from "@/hooks/useReactorServer.js";
import { useServices } from "@/hooks/useServices.js";
import { useDevelopmentAllowed } from "@/hooks/useInterfaceMode.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { runUserActionAsync } from "@/lib/userActionTelemetry.js";
import { ReactorServerLoginForm } from "@/login/ReactorServerLoginForm.js";
import { AccountProfilePanel } from "@/settings/account/AccountProfilePanel.js";
import { SettingsBadge, SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

export function AccountSection() {
  const { intl } = useZCodeIntl();
  const { reactorServerService } = useServices();
  const developmentAllowed = useDevelopmentAllowed();
  const {
    status,
    loading,
    busy,
    error,
    logout,
    syncModels,
    changePassword,
    updateProfile,
    refreshProfile,
    openChangePasswordPage,
  } = useReactorServer();
  const profileRefreshRequested = useRef(false);

  // 旧版本本地缓存没有 email 字段：账户页首次打开时向服务端补拉一次资料，
  // 否则「邮箱」会一直显示未绑定。只触发一次，失败也不循环重试（下次打开再试）。
  useEffect(() => {
    if (profileRefreshRequested.current) return;
    if (!status?.loggedIn || status.user?.email) return;
    profileRefreshRequested.current = true;
    void refreshProfile();
  }, [refreshProfile, status]);

  const handleLogout = useCallback(async () => {
    await runUserActionAsync({
      input: { featureId: "settings.account", action: "logout", trigger: "button" },
      operation: () => logout(),
      completed: { resultSource: "local_commit" },
      failureStage: "reactor_server_logout",
    });
  }, [logout]);

  const handleSyncModels = useCallback(() => {
    void runUserActionAsync({
      input: { featureId: "settings.account", action: "refresh_models", trigger: "button" },
      operation: () => syncModels(),
      completed: { resultSource: "platform_result" },
      failureStage: "reactor_server_sync_models",
    });
  }, [syncModels]);

  if (loading) {
    return (
      <div
        data-testid={TID_REACTOR_SERVER_STATUS}
        data-state="loading"
        className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-6 text-ui-base text-foreground-subtle"
      >
        <Loader2 className="size-4 animate-spin" />
        {intl.formatMessage({ id: "settings.account.status.loading" })}
      </div>
    );
  }

  if (!status?.loggedIn) {
    return <ReactorServerLoginForm variant="settings" />;
  }

  return (
    <div className="space-y-6" data-testid={TID_ACCOUNT_SECTION}>
      {error || status.lastError ? (
        <div
          data-testid={TID_REACTOR_SERVER_STATUS}
          data-state="error"
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-ui-base text-destructive"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{error ?? status.lastError}</span>
        </div>
      ) : null}

      <AccountProfilePanel
        status={status}
        busy={busy}
        canUpdateProfile={Boolean(reactorServerService?.updateProfile)}
        onUpdateProfile={updateProfile}
        onSyncModels={handleSyncModels}
        onLogout={() => void handleLogout()}
        onChangePassword={(oldPassword, newPassword) => changePassword(oldPassword, newPassword)}
        openChangePasswordPage={openChangePasswordPage}
      />

      <SettingsGroupCard>
        <SettingsRow
          label={intl.formatMessage({ id: "settings.account.capability.label" })}
          description={intl.formatMessage({ id: "settings.account.capability.hint" })}
          control={
            <SettingsBadge>
              {intl.formatMessage({
                id:
                  developmentAllowed === true
                    ? "settings.account.capability.developer"
                    : developmentAllowed === false
                      ? "settings.account.capability.office"
                      : "settings.account.capability.unknown",
              })}
            </SettingsBadge>
          }
        />
      </SettingsGroupCard>
    </div>
  );
}
