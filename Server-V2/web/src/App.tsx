import { lazy, Suspense, useEffect, type ReactNode } from "react"
import { DirectionProvider } from "@base-ui/react/direction-provider"
import { useTranslation } from "react-i18next"
import {
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from "react-router-dom"

import { SkillTagsProvider } from "@/components/skill-tags-provider"
import { Dashboard } from "@/components/dashboard"
import { LicenseGuard } from "@/components/license-guard"
import { useAuth } from "@/hooks/use-auth"
import {
  CONSOLE_PAGES,
  CONSOLE_PATH,
  CONSOLE_ROUTES,
  DEFAULT_CONSOLE_PATH,
  LOGIN_PATH,
  PASSWORD_CHANGE_PATH,
} from "@/lib/routes"
import { ConsolePage } from "@/pages/admin/console-page"
import { BillingDetailsPage } from "@/pages/admin/billing-details-page"
import { BillingSettingsPage } from "@/pages/admin/billing-settings-page"
import { ExpertsPage } from "@/pages/admin/experts-page"
import { FeedbackPage } from "@/pages/admin/feedback-page"
import { InterfaceModePage } from "@/pages/admin/interface-mode-page"
import { KbPage } from "@/pages/admin/kb-page"
import { KbCollaborationPage } from "@/pages/admin/kb-collaboration-page"
import { LoginPage } from "@/pages/login-page"
import { DeviceAuthorizationPage } from "@/pages/device-authorization-page"
import { ClientLoginPage } from "@/pages/client-login-page"
import { ConversationHistoryPage } from "@/pages/admin/conversation-history-page"
import { MemberAnalysisPage } from "@/pages/admin/member-analysis-page"
import { TaskAnalysisPage } from "@/pages/admin/task-analysis-page"
import { MembersAndGroupsPage } from "@/pages/admin/members-and-groups-page"
import { ModelsPage } from "@/pages/admin/models-page"
import { AnalyticsPage } from "@/pages/admin/analytics-page"
import { NoticesPage } from "@/pages/admin/notices-page"
import { OperationLogsPage } from "@/pages/admin/operation-logs-page"
import { OtherSettingsPage } from "@/pages/admin/other-settings-page"
import { QuotaAlertsPage } from "@/pages/admin/quota-alerts-page"
import { CreditRequestsPage } from "@/pages/admin/credit-requests-page"
import { RealtimeStatusPage } from "@/pages/admin/realtime-status-page"
import { PlatformOpsPage } from "@/pages/admin/platform-ops-page"
import { RolePermissionsPage } from "@/pages/admin/role-permissions-page"
import { SecurityPage } from "@/pages/admin/security-page"
import { RulesPage } from "@/pages/admin/rules-page"
import { ResourcePacksPage } from "@/pages/admin/resource-packs-page"
import { StandardsPage } from "@/pages/admin/standards-page"
import { SyncLogsPage } from "@/pages/admin/sync-logs-page"
import { TerminologyPage } from "@/pages/admin/terminology-page"
import { SkillsPage } from "@/pages/admin/skills-page"
import { SoftwareUpdatesPage } from "@/pages/admin/software-updates-page"
import { PluginMarketPage } from "@/pages/admin/plugin-market-page"
import { TaskHistoryPage } from "@/pages/admin/task-history-page"
import { ResourceAnalysisPage } from "@/pages/admin/resource-analysis-page"
import { SessionDetailPage } from "@/pages/admin/session-detail-page"
import { ToolsPage } from "@/pages/admin/tools-page"
import { UsagePage } from "@/pages/admin/usage-page"
import { PasswordChangeRequiredPage } from "@/pages/password-change-required-page"

const KbDocumentPage = lazy(() => import("@/pages/admin/kb-document-page"))
const KbDetailPage = lazy(() => import("@/pages/admin/kb-detail-page"))
const KbChatPage = lazy(() => import("@/pages/admin/kb-chat-page"))

function RequireAuth() {
  const { isLoading, user } = useAuth()
  const location = useLocation()
  if (isLoading) return <PageLoading />
  if (!user) return <Navigate to={LOGIN_PATH} replace />
  // 角色判定必须早于强制改密：管理台只服务 admin / group_admin，
  // 普通用户改完密码也进不来。先判角色，登录页会给「该入口仅供管理员使用」+ 退出按钮；
  // 反过来先判改密，就会把普通用户推进强制改密页（该页无可退出入口）而锁死。
  if (user.role !== "admin" && user.role !== "group_admin")
    return <Navigate to={LOGIN_PATH} replace />
  if (user.must_change_password && location.pathname !== PASSWORD_CHANGE_PATH)
    return <Navigate to={PASSWORD_CHANGE_PATH} replace />
  if (user.role === "group_admin")
    return (
      <SkillTagsProvider>
        <Outlet />
      </SkillTagsProvider>
    )

  return (
    <LicenseGuard>
      <SkillTagsProvider>
        <Outlet />
      </SkillTagsProvider>
    </LicenseGuard>
  )
}

function RequireSession({ children }: { children: ReactNode }) {
  const { isLoading, user } = useAuth()
  if (isLoading) return <PageLoading />
  if (!user) return <Navigate to={LOGIN_PATH} replace />
  return <>{children}</>
}

function PageLoading() {
  return (
    <main
      className="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground"
      role="status"
    >
      正在检查登录状态…
    </main>
  )
}

function RequireAdminPage({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  if (user?.role !== "admin") {
    return <Navigate to={DEFAULT_CONSOLE_PATH} replace />
  }
  return <>{children}</>
}

export function App() {
  const { i18n, t } = useTranslation()
  const location = useLocation()

  useEffect(() => {
    if (location.pathname !== LOGIN_PATH && location.pathname !== "/") {
      document.title = t("app.documentTitle")
    }
  }, [location.pathname, t])

  return (
    <DirectionProvider direction={i18n.dir()}>
      <Routes>
        <Route path="/" element={<Navigate to={LOGIN_PATH} replace />} />
        <Route path={LOGIN_PATH} element={<LoginPage />} />
        <Route
          path={PASSWORD_CHANGE_PATH}
          element={
            <RequireSession>
              <PasswordChangeRequiredPage />
            </RequireSession>
          }
        />
        <Route path="/device" element={<DeviceAuthorizationPage />} />
        <Route path="/client-login" element={<ClientLoginPage />} />
        <Route element={<RequireAuth />}>
          <Route path={CONSOLE_PATH} element={<Dashboard />}>
            <Route
              index
              element={<Navigate to={DEFAULT_CONSOLE_PATH} replace />}
            />
            <Route
              path="resources/knowledge-bases"
              element={<Navigate to={CONSOLE_ROUTES.kb} replace />}
            />
            {/* Reactor：总览已由平台运营取代，旧地址重定向，避免书签失效。 */}
            <Route
              path={CONSOLE_ROUTES.overview.slice(CONSOLE_PATH.length + 1)}
              element={<Navigate to={CONSOLE_ROUTES.platformOps} replace />}
            />
            {/* Reactor：桌面策略已并入「安全」，旧地址重定向，避免书签失效。 */}
            <Route
              path={CONSOLE_ROUTES.desktopPolicy.slice(
                CONSOLE_PATH.length + 1
              )}
              element={<Navigate to={CONSOLE_ROUTES.security} replace />}
            />
            {CONSOLE_PAGES.map((page) => (
              <Route
                key={page.path}
                path={page.path.slice(CONSOLE_PATH.length + 1)}
                element={
                  page.path === CONSOLE_ROUTES.platformOps ? (
                    <RequireAdminPage>
                      <PlatformOpsPage />
                    </RequireAdminPage>
                  ) : page.path === CONSOLE_ROUTES.realtimeStatus ? (
                    <RealtimeStatusPage />
                  ) : page.path === CONSOLE_ROUTES.usage ? (
                    <RequireAdminPage>
                      <UsagePage />
                    </RequireAdminPage>
                  ) : page.path === CONSOLE_ROUTES.taskHistory ? (
                    <TaskHistoryPage />
                  ) : page.path === CONSOLE_ROUTES.conversationHistory ? (
                    <ConversationHistoryPage />
                  ) : page.path === CONSOLE_ROUTES.memberAnalysis ? (
                    <MemberAnalysisPage />
                  ) : page.path === CONSOLE_ROUTES.taskAnalysis ? (
                    <TaskAnalysisPage />
                  ) : page.path === CONSOLE_ROUTES.resourceAnalysis ? (
                    <ResourceAnalysisPage />
                  ) : page.path === CONSOLE_ROUTES.models ? (
                    <ModelsPage />
                  ) : page.path === CONSOLE_ROUTES.kb ? (
                    <KbPage />
                  ) : page.path === CONSOLE_ROUTES.rules ? (
                    <RulesPage />
                  ) : page.path === CONSOLE_ROUTES.skills ? (
                    <SkillsPage />
                  ) : page.path === CONSOLE_ROUTES.experts ? (
                    <ExpertsPage />
                  ) : page.path === CONSOLE_ROUTES.tools ? (
                    <ToolsPage />
                  ) : page.path === CONSOLE_ROUTES.billingDetails ? (
                    <BillingDetailsPage />
                  ) : page.path === CONSOLE_ROUTES.billingSettings ? (
                    <BillingSettingsPage />
                  ) : page.path === CONSOLE_ROUTES.membersAndGroups ? (
                    <MembersAndGroupsPage />
                  ) : page.path === CONSOLE_ROUTES.feedback ? (
                    <FeedbackPage />
                  ) : page.path === CONSOLE_ROUTES.operationLogs ? (
                    <OperationLogsPage />
                  ) : page.path === CONSOLE_ROUTES.security ? (
                    <SecurityPage />
                  ) : page.path === CONSOLE_ROUTES.otherSettings ? (
                    <OtherSettingsPage />
                  ) : (
                    <ConsolePage />
                  )
                }
              />
            ))}
            <Route
              path={CONSOLE_ROUTES.standards.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <StandardsPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.terminology.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <TerminologyPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.interfaceMode.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <InterfaceModePage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.syncLogs.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <SyncLogsPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.softwareUpdates.slice(
                CONSOLE_PATH.length + 1
              )}
              element={
                <RequireAdminPage>
                  <SoftwareUpdatesPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.notices.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <NoticesPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.pluginMarket.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <PluginMarketPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.analytics.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <AnalyticsPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.resourcePacks.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <ResourcePacksPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.quotaAlerts.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <QuotaAlertsPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.creditRequests.slice(CONSOLE_PATH.length + 1)}
              element={
                <RequireAdminPage>
                  <CreditRequestsPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.rolePermissions.slice(
                CONSOLE_PATH.length + 1
              )}
              element={
                <RequireAdminPage>
                  <RolePermissionsPage />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.permissionChanges.slice(
                CONSOLE_PATH.length + 1
              )}
              element={
                <RequireAdminPage>
                  <OperationLogsPage permissionOnly />
                </RequireAdminPage>
              }
            />
            <Route
              path={CONSOLE_ROUTES.kbCollaboration.slice(
                CONSOLE_PATH.length + 1
              )}
              element={
                <RequireAdminPage>
                  <KbCollaborationPage />
                </RequireAdminPage>
              }
            />
            <Route
              path="resources/kb/:kbId"
              element={
                <Suspense fallback={<PageLoading />}>
                  <KbDetailPage />
                </Suspense>
              }
            />
            <Route
              path="resources/kb/:kbId/chat"
              element={
                <Suspense fallback={<PageLoading />}>
                  <KbChatPage />
                </Suspense>
              }
            />
            <Route
              path="resources/kb/:kbId/documents/:documentId"
              element={
                <Suspense fallback={<PageLoading />}>
                  <KbDocumentPage />
                </Suspense>
              }
            />
            <Route
              path={CONSOLE_ROUTES.sessionDetail.slice(CONSOLE_PATH.length + 1)}
              element={<SessionDetailPage />}
            />
            <Route
              path="*"
              element={<Navigate to={DEFAULT_CONSOLE_PATH} replace />}
            />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to={LOGIN_PATH} replace />} />
      </Routes>
    </DirectionProvider>
  )
}

export default App
