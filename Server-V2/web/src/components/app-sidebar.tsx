"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { NavLink } from "react-router-dom"

import { BrandLogo } from "@/components/brand-logo"
import paidLicenseLogo from "@/assets/paid-license-logo.webp"
import { NavMain } from "@/components/nav-main"
import { NavUser } from "@/components/nav-user"
import { VersionUpgradeButton } from "@/components/version-upgrade-button"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ChartRingIcon,
  Clock01Icon,
  DocumentValidationIcon,
  RoboticIcon,
  ShieldKeyIcon,
  TokenCircleIcon,
  ToolboxIcon,
} from "@hugeicons/core-free-icons"
import { CONSOLE_ROUTES, DEFAULT_CONSOLE_PATH } from "@/lib/routes"
import { useAuth } from "@/hooks/use-auth"
import { useLicenseStatus } from "@/hooks/use-license-status"

export function AppSidebar({
  onLogout,
  productName,
  ...props
}: React.ComponentProps<typeof Sidebar> & {
  onLogout: () => void
  productName: string
}) {
  const { i18n, t } = useTranslation()
  const { user } = useAuth()
  const license = useLicenseStatus()
  const navMain = [
    // 平台运营（仅 admin）：默认落地页，高频直达项，不进折叠组。
    ...(user?.role === "admin"
      ? [
          {
            title: t("pages.rolesOps.platform.title"),
            url: CONSOLE_ROUTES.platformOps,
            icon: <HugeiconsIcon icon={ChartRingIcon} strokeWidth={2} />,
          },
        ]
      : []),
    {
      title: t("sections.monitoring"),
      url: CONSOLE_ROUTES.realtimeStatus,
      icon: <HugeiconsIcon icon={TokenCircleIcon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.realtimeStatus.title"),
          url: CONSOLE_ROUTES.realtimeStatus,
        },
        ...(user?.role === "admin"
          ? [
              {
                title: t("pages.rolesOps.usage.title"),
                url: CONSOLE_ROUTES.usage,
              },
              {
                title: t("pages.batch3.quotaAlerts.title"),
                url: CONSOLE_ROUTES.quotaAlerts,
              },
              {
                title: t("pages.batch3.creditRequests.title"),
                url: CONSOLE_ROUTES.creditRequests,
              },
            ]
          : []),
        {
          title: t("pages.billingSettings.title"),
          url: CONSOLE_ROUTES.billingSettings,
          disabled: user?.role === "group_admin",
        },
        {
          title: t("pages.billingDetails.title"),
          url: CONSOLE_ROUTES.billingDetails,
        },
      ],
    },
    {
      title: t("sections.usageRecords"),
      url: CONSOLE_ROUTES.taskHistory,
      icon: <HugeiconsIcon icon={Clock01Icon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.taskHistory.title"),
          url: CONSOLE_ROUTES.taskHistory,
        },
        {
          title: t("pages.conversationHistory.title"),
          url: CONSOLE_ROUTES.conversationHistory,
        },
        ...(
          [
            ["memberAnalysis", CONSOLE_ROUTES.memberAnalysis],
            ["taskAnalysis", CONSOLE_ROUTES.taskAnalysis],
            ["resourceAnalysis", CONSOLE_ROUTES.resourceAnalysis],
          ] as const
        ).map(([name, url]) => ({
          title: t(`pages.sessionReporting.${name}.title`),
          url,
        })),
      ],
    },
    {
      title: t("sections.aiResources"),
      url: CONSOLE_ROUTES.models,
      disabled: user?.role === "group_admin",
      icon: <HugeiconsIcon icon={RoboticIcon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.models.title"),
          url: CONSOLE_ROUTES.models,
        },
        {
          title: t("pages.skills.title"),
          url: CONSOLE_ROUTES.skills,
        },
        {
          title: t("pages.experts.title"),
          url: CONSOLE_ROUTES.experts,
        },
        {
          title: t("pages.tools.title"),
          url: CONSOLE_ROUTES.tools,
        },
        // 插件市场只对管理员开放：group_admin 没有 admin:plugin-market 权限，
        // 显式隐藏入口而不是让点进去 403。
        ...(user?.role === "admin"
          ? [
              {
                title: t("pages.batch3.pluginMarket.title"),
                url: CONSOLE_ROUTES.pluginMarket,
              },
            ]
          : []),
        {
          title: t("pages.knowledgeBases.title"),
          url: CONSOLE_ROUTES.kb,
        },
        ...(user?.role === "admin"
          ? [
              {
                title: t("pages.kbCollab.title"),
                url: CONSOLE_ROUTES.kbCollaboration,
              },
            ]
          : []),
        {
          title: t("pages.rules.title"),
          url: CONSOLE_ROUTES.rules,
        },
        ...(user?.role === "admin"
          ? [
              {
                title: t("pages.analytics.title"),
                url: CONSOLE_ROUTES.analytics,
              },
            ]
          : []),
        {
          title: t("pages.resourcePacks.title"),
          url: CONSOLE_ROUTES.resourcePacks,
        },
      ],
    },
    ...(user?.role === "admin"
      ? [
          {
            title: t("sections.governance"),
            url: CONSOLE_ROUTES.standards,
            icon: (
              <HugeiconsIcon icon={DocumentValidationIcon} strokeWidth={2} />
            ),
            items: [
              {
                title: t("pages.governance.standards.title"),
                url: CONSOLE_ROUTES.standards,
              },
              {
                title: t("pages.governance.terminology.title"),
                url: CONSOLE_ROUTES.terminology,
              },
              {
                title: t("pages.governance.interfaceMode.title"),
                url: CONSOLE_ROUTES.interfaceMode,
              },
            ],
          },
        ]
      : []),
    {
      title: t("sections.access"),
      url: CONSOLE_ROUTES.membersAndGroups,
      icon: <HugeiconsIcon icon={ShieldKeyIcon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.membersAndGroups.title"),
          url: CONSOLE_ROUTES.membersAndGroups,
        },
        ...(user?.role === "admin"
          ? [
              {
                title: t("pages.rolesOps.roles.title"),
                url: CONSOLE_ROUTES.rolePermissions,
              },
              {
                title: t("pages.governance.syncLogs.title"),
                url: CONSOLE_ROUTES.syncLogs,
              },
              {
                title: t("pages.permissionChanges.title"),
                url: CONSOLE_ROUTES.permissionChanges,
              },
            ]
          : []),
        {
          title: t("pages.operationLogs.title"),
          url: CONSOLE_ROUTES.operationLogs,
        },
      ],
    },
    {
      title: t("sections.desktop"),
      url: CONSOLE_ROUTES.security,
      icon: <HugeiconsIcon icon={ToolboxIcon} strokeWidth={2} />,
      items: [
        ...(user?.role === "admin"
          ? [
              {
                title: t("pages.batch2.softwareUpdates.title"),
                url: CONSOLE_ROUTES.softwareUpdates,
              },
              {
                title: t("pages.batch3.notices.title"),
                url: CONSOLE_ROUTES.notices,
              },
            ]
          : []),
        {
          title: t("pages.security.title"),
          url: CONSOLE_ROUTES.security,
          disabled: user?.role !== "admin",
        },
        {
          title: t("pages.otherSettings.title"),
          url: CONSOLE_ROUTES.otherSettings,
          disabled: user?.role === "group_admin",
        },
        {
          title: t("pages.feedback.title"),
          url: CONSOLE_ROUTES.feedback,
        },
      ],
    },
  ]

  return (
    <Sidebar
      variant="inset"
      side={i18n.dir() === "rtl" ? "right" : "left"}
      dir={i18n.dir()}
      {...props}
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              render={<NavLink to={DEFAULT_CONSOLE_PATH} />}
            >
              <div className="size-8 shrink-0 overflow-hidden rounded-lg">
                <BrandLogo
                  alt=""
                  className="size-full object-contain"
                  fallback={
                    license?.state === "valid" ? (
                      <img
                        src={paidLicenseLogo}
                        alt=""
                        className="size-full object-contain"
                      />
                    ) : (
                      <>
                        <img
                          src="/logo-light.png"
                          alt=""
                          className="size-full object-contain dark:hidden"
                        />
                        <img
                          src="/logo-dark.png"
                          alt=""
                          className="hidden size-full object-contain dark:block"
                        />
                      </>
                    )
                  }
                />
              </div>
              <div className="grid flex-1 text-start text-sm leading-tight">
                <span className="truncate font-medium">{productName}</span>
                <span className="truncate text-xs">
                  {t("app.adminConsole")}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={navMain} />
      </SidebarContent>
      <SidebarFooter>
        <VersionUpgradeButton className="w-full" variant="outline" showIcon />
        <NavUser
          key={user?.id ?? "anonymous"}
          user={{
            name: user?.name ?? "Reactor Work Admin",
            email: user?.email ?? "",
            avatar_url: user?.avatar_url,
          }}
          onLogout={onLogout}
        />
      </SidebarFooter>
    </Sidebar>
  )
}
