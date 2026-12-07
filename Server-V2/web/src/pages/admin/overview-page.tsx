import { useTranslation } from "react-i18next"
import {
  AiChat02Icon,
  RoboticIcon,
  Task01Icon,
  UserMultiple02Icon,
} from "@hugeicons/core-free-icons"

import { useStatistics } from "@/hooks/use-statistics"
import { CONSOLE_ROUTES } from "@/lib/routes"
import type {
  MemberOverview,
  ModelOverview,
  SessionOverview,
} from "@/lib/statistics"
import { formatTokens } from "@/lib/token-format"
import { OverviewMetric } from "./member-analysis-page"

/**
 * 总览只做跨页汇总：一行关键指标 + 跳转到各自详情页。
 *
 * 2026-12-07：原实现直接拼了 RealtimeStatusPage / MemberAnalysisPage /
 * TaskAnalysisPage 的 overviewOnly 版本，同一批指标在总览和详情页各渲染一遍，
 * 且三页的趋势图、Top 榜也跟着重复。改为在这里独立取三份 overview，
 * 只保留「一眼可看的数字」，细节交给详情页。
 */
export function OverviewPage() {
  const { t, i18n } = useTranslation()
  const number = new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language)
  const models = useStatistics<ModelOverview>(
    "/api/admin/v1/statistics/models/overview"
  )
  const members = useStatistics<MemberOverview>(
    "/api/admin/v1/statistics/session-reporting/members/overview"
  )
  const sessions = useStatistics<SessionOverview>(
    "/api/admin/v1/statistics/session-reporting/sessions/overview"
  )

  const formatCount = (value?: number) =>
    value === undefined ? "—" : number.format(value)
  const modelSummary = models.data?.last_24h
  const period24h = t("pages.realtimeStatus.period24h")

  return (
    <section className="flex min-w-0 flex-1 flex-col gap-5 p-4 pt-0">
      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        <OverviewMetric
          title={t("pages.realtimeStatus.metrics.totalTasks")}
          value={formatCount(sessions.data?.total_sessions)}
          note={t("pages.overview.totalSessionsNote")}
          loading={sessions.loading}
          icon={Task01Icon}
          to={CONSOLE_ROUTES.taskAnalysis}
        />
        <OverviewMetric
          title={t("pages.realtimeStatus.metrics.totalUsers")}
          value={formatCount(members.data?.total_members)}
          note={t("pages.overview.totalMembersNote")}
          loading={members.loading}
          icon={UserMultiple02Icon}
          to={CONSOLE_ROUTES.memberAnalysis}
        />
        <OverviewMetric
          title={t("pages.realtimeStatus.metrics.modelCalls")}
          qualifier={period24h}
          value={formatCount(modelSummary?.model_calls)}
          note={t("pages.overview.modelCallsNote")}
          loading={models.loading}
          icon={RoboticIcon}
          to={CONSOLE_ROUTES.realtimeStatus}
        />
        <OverviewMetric
          title={t("pages.realtimeStatus.metrics.inputTokens")}
          qualifier={period24h}
          value={formatTokens(modelSummary?.input_tokens)}
          note={t("pages.overview.inputTokensNote")}
          loading={models.loading}
          icon={AiChat02Icon}
          to={CONSOLE_ROUTES.realtimeStatus}
        />
        <OverviewMetric
          title={t("pages.realtimeStatus.metrics.outputTokens")}
          qualifier={period24h}
          value={formatTokens(modelSummary?.output_tokens)}
          note={t("pages.overview.outputTokensNote")}
          loading={models.loading}
          icon={AiChat02Icon}
          to={CONSOLE_ROUTES.realtimeStatus}
        />
        <OverviewMetric
          title={t("pages.realtimeStatus.metrics.conversations")}
          value={formatCount(sessions.data?.total_messages)}
          note={t("pages.overview.totalMessagesNote")}
          loading={sessions.loading}
          icon={AiChat02Icon}
          to={CONSOLE_ROUTES.taskAnalysis}
        />
      </div>
    </section>
  )
}
