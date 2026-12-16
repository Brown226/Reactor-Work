export const LOGIN_PATH = "/login"
export const PASSWORD_CHANGE_PATH = "/change-password"
export const CONSOLE_PATH = "/admin"

export const CONSOLE_ROUTES = {
  environments: `${CONSOLE_PATH}/environments/instances`,
  environmentCapacity: `${CONSOLE_PATH}/environments/capacity`,
  environmentQuotas: `${CONSOLE_PATH}/environments/quotas`,
  overview: `${CONSOLE_PATH}/statistics/overview`,
  platformOps: `${CONSOLE_PATH}/statistics/platform`,
  realtimeStatus: `${CONSOLE_PATH}/statistics/models`,
  usage: `${CONSOLE_PATH}/statistics/usage`,
  taskHistory: `${CONSOLE_PATH}/statistics/task-history`,
  conversationHistory: `${CONSOLE_PATH}/statistics/conversation-history`,
  sessionDetail: `${CONSOLE_PATH}/statistics/session-reporting/sessions/:sessionId`,
  memberAnalysis: `${CONSOLE_PATH}/statistics/members`,
  taskAnalysis: `${CONSOLE_PATH}/statistics/sessions`,
  resourceAnalysis: `${CONSOLE_PATH}/statistics/ai-behavior`,
  models: `${CONSOLE_PATH}/resources/models`,
  kb: `${CONSOLE_PATH}/resources/kb`,
  kbCollaboration: `${CONSOLE_PATH}/resources/kb-collaboration`,
  skills: `${CONSOLE_PATH}/resources/skills`,
  experts: `${CONSOLE_PATH}/resources/experts`,
  tools: `${CONSOLE_PATH}/resources/tools`,
  rules: `${CONSOLE_PATH}/resources/rules`,
  resourcePacks: `${CONSOLE_PATH}/resources/packs`,
  analytics: `${CONSOLE_PATH}/resources/analytics`,
  standards: `${CONSOLE_PATH}/governance/standards`,
  terminology: `${CONSOLE_PATH}/governance/terminology`,
  interfaceMode: `${CONSOLE_PATH}/governance/interface-mode`,
  billingDetails: `${CONSOLE_PATH}/billing/details`,
  billingSettings: `${CONSOLE_PATH}/billing/settings`,
  creditRequests: `${CONSOLE_PATH}/billing/credit-requests`,
  membersAndGroups: `${CONSOLE_PATH}/settings/members`,
  feedback: `${CONSOLE_PATH}/settings/feedback`,
  operationLogs: `${CONSOLE_PATH}/settings/operation-logs`,
  permissionChanges: `${CONSOLE_PATH}/settings/permission-changes`,
  security: `${CONSOLE_PATH}/settings/security`,
  otherSettings: `${CONSOLE_PATH}/settings/other`,
  engineHosts: `${CONSOLE_PATH}/settings/engine-hosts`,
  syncLogs: `${CONSOLE_PATH}/system/sync-logs`,
  softwareUpdates: `${CONSOLE_PATH}/system/software-updates`,
  notices: `${CONSOLE_PATH}/system/notices`,
  pluginMarket: `${CONSOLE_PATH}/resources/plugins`,
  desktopPolicy: `${CONSOLE_PATH}/system/desktop-policy`,
  quotaAlerts: `${CONSOLE_PATH}/system/quota-alerts`,
  rolePermissions: `${CONSOLE_PATH}/settings/roles`,
} as const

export const DEFAULT_CONSOLE_PATH = CONSOLE_ROUTES.platformOps

export const CONSOLE_PAGES = [
  {
    path: CONSOLE_ROUTES.platformOps,
    sectionKey: "sections.monitoring",
    sectionPath: CONSOLE_ROUTES.platformOps,
    titleKey: "pages.rolesOps.platform.title",
    descriptionKey: "pages.rolesOps.platform.description",
  },
  {
    path: CONSOLE_ROUTES.realtimeStatus,
    sectionKey: "sections.monitoring",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: "pages.realtimeStatus.title",
    descriptionKey: "pages.realtimeStatus.description",
  },
  {
    path: CONSOLE_ROUTES.usage,
    sectionKey: "sections.monitoring",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: "pages.rolesOps.usage.title",
    descriptionKey: "pages.rolesOps.usage.description",
  },
  {
    path: CONSOLE_ROUTES.taskHistory,
    sectionKey: "sections.usageRecords",
    sectionPath: CONSOLE_ROUTES.taskHistory,
    titleKey: "pages.taskHistory.title",
    descriptionKey: "pages.taskHistory.description",
  },
  {
    path: CONSOLE_ROUTES.conversationHistory,
    sectionKey: "sections.usageRecords",
    sectionPath: CONSOLE_ROUTES.taskHistory,
    titleKey: "pages.conversationHistory.title",
    descriptionKey: "pages.conversationHistory.description",
  },
  ...(
    [
      ["memberAnalysis", CONSOLE_ROUTES.memberAnalysis],
      ["taskAnalysis", CONSOLE_ROUTES.taskAnalysis],
      ["resourceAnalysis", CONSOLE_ROUTES.resourceAnalysis],
    ] as const
  ).map(([name, path]) => ({
    path,
    sectionKey: "sections.usageRecords",
    sectionPath: CONSOLE_ROUTES.taskHistory,
    titleKey: `pages.sessionReporting.${name}.title`,
    descriptionKey: `pages.sessionReporting.${name}.description`,
  })),
  {
    path: CONSOLE_ROUTES.models,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.models.title",
    descriptionKey: "pages.models.description",
  },
  {
    path: CONSOLE_ROUTES.kb,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.knowledgeBases.title",
    descriptionKey: "pages.knowledgeBases.description",
  },
  {
    path: CONSOLE_ROUTES.skills,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.skills.title",
    descriptionKey: "pages.skills.description",
  },
  {
    path: CONSOLE_ROUTES.experts,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.experts.title",
    descriptionKey: "pages.experts.description",
  },
  {
    path: CONSOLE_ROUTES.tools,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.tools.title",
    descriptionKey: "pages.tools.description",
  },
  {
    path: CONSOLE_ROUTES.rules,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.rules.title",
    descriptionKey: "pages.rules.description",
  },
  {
    path: CONSOLE_ROUTES.billingDetails,
    sectionKey: "sections.monitoring",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: "pages.billingDetails.title",
    descriptionKey: "pages.billingDetails.description",
  },
  {
    path: CONSOLE_ROUTES.billingSettings,
    sectionKey: "sections.monitoring",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: "pages.billingSettings.title",
    descriptionKey: "pages.billingSettings.description",
  },
  {
    path: CONSOLE_ROUTES.membersAndGroups,
    sectionKey: "sections.access",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.membersAndGroups.title",
    descriptionKey: "pages.membersAndGroups.description",
  },
  {
    path: CONSOLE_ROUTES.feedback,
    sectionKey: "sections.desktop",
    sectionPath: CONSOLE_ROUTES.security,
    titleKey: "pages.feedback.title",
    descriptionKey: "pages.feedback.description",
  },
  {
    path: CONSOLE_ROUTES.operationLogs,
    sectionKey: "sections.access",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.operationLogs.title",
    descriptionKey: "pages.operationLogs.description",
  },
  {
    path: CONSOLE_ROUTES.security,
    sectionKey: "sections.desktop",
    sectionPath: CONSOLE_ROUTES.security,
    titleKey: "pages.security.title",
    descriptionKey: "pages.security.description",
  },
  {
    path: CONSOLE_ROUTES.otherSettings,
    sectionKey: "sections.desktop",
    sectionPath: CONSOLE_ROUTES.security,
    titleKey: "pages.otherSettings.title",
    descriptionKey: "pages.otherSettings.description",
  },
] as const

export const ADMIN_CONSOLE_PAGES = [
  {
    path: CONSOLE_ROUTES.standards,
    sectionKey: "sections.governance",
    sectionPath: CONSOLE_ROUTES.standards,
    titleKey: "pages.governance.standards.title",
    descriptionKey: "pages.governance.standards.description",
  },
  {
    path: CONSOLE_ROUTES.terminology,
    sectionKey: "sections.governance",
    sectionPath: CONSOLE_ROUTES.standards,
    titleKey: "pages.governance.terminology.title",
    descriptionKey: "pages.governance.terminology.description",
  },
  {
    path: CONSOLE_ROUTES.interfaceMode,
    sectionKey: "sections.governance",
    sectionPath: CONSOLE_ROUTES.standards,
    titleKey: "pages.governance.interfaceMode.title",
    descriptionKey: "pages.governance.interfaceMode.description",
  },
  {
    path: CONSOLE_ROUTES.kbCollaboration,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.kbCollab.title",
    descriptionKey: "pages.kbCollab.description",
  },
  {
    path: CONSOLE_ROUTES.quotaAlerts,
    sectionKey: "sections.monitoring",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: "pages.batch3.quotaAlerts.title",
    descriptionKey: "pages.batch3.quotaAlerts.description",
  },
  {
    path: CONSOLE_ROUTES.creditRequests,
    sectionKey: "sections.monitoring",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: "pages.batch3.creditRequests.title",
    descriptionKey: "pages.batch3.creditRequests.description",
  },
  {
    path: CONSOLE_ROUTES.rolePermissions,
    sectionKey: "sections.access",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.rolesOps.roles.title",
    descriptionKey: "pages.rolesOps.roles.description",
  },
  {
    path: CONSOLE_ROUTES.permissionChanges,
    sectionKey: "sections.access",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.permissionChanges.title",
    descriptionKey: "pages.permissionChanges.description",
  },
  {
    path: CONSOLE_ROUTES.syncLogs,
    sectionKey: "sections.access",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.governance.syncLogs.title",
    descriptionKey: "pages.governance.syncLogs.description",
  },
  {
    path: CONSOLE_ROUTES.softwareUpdates,
    sectionKey: "sections.desktop",
    sectionPath: CONSOLE_ROUTES.security,
    titleKey: "pages.batch2.softwareUpdates.title",
    descriptionKey: "pages.batch2.softwareUpdates.description",
  },
  {
    path: CONSOLE_ROUTES.notices,
    sectionKey: "sections.desktop",
    sectionPath: CONSOLE_ROUTES.security,
    titleKey: "pages.batch3.notices.title",
    descriptionKey: "pages.batch3.notices.description",
  },
  {
    path: CONSOLE_ROUTES.pluginMarket,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.batch3.pluginMarket.title",
    descriptionKey: "pages.batch3.pluginMarket.description",
  },
  {
    path: CONSOLE_ROUTES.resourcePacks,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.resourcePacks.title",
    descriptionKey: "pages.resourcePacks.description",
  },
  {
    path: CONSOLE_ROUTES.analytics,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.analytics.title",
    descriptionKey: "pages.analytics.description",
  },
] as const

export function getConsolePage(pathname: string) {
  return (
    CONSOLE_PAGES.find((page) => page.path === pathname) ??
    ADMIN_CONSOLE_PAGES.find((page) => page.path === pathname) ??
    (pathname.startsWith(`${CONSOLE_ROUTES.kb}/`)
      ? {
          path: pathname,
          sectionKey: "sections.aiResources",
          sectionPath: CONSOLE_ROUTES.models,
          titleKey: "pages.knowledgeBases.preview",
          descriptionKey: "pages.knowledgeBases.description",
        }
      : undefined) ??
    (pathname.startsWith(CONSOLE_ROUTES.sessionDetail.replace(":sessionId", ""))
      ? {
          path: pathname,
          sectionKey: "sections.usageRecords",
          sectionPath: CONSOLE_ROUTES.taskHistory,
          titleKey: "pages.sessionReporting.detail.title",
          descriptionKey: "pages.sessionReporting.detail.description",
        }
      : undefined)
  )
}
