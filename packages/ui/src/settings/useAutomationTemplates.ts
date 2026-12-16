import { useEffect, useMemo } from "react";
import { isValidCronExpr, type IClientScenesService } from "@zcode/services";
import {
  isClientScenesBusinessError,
  useClientScenesResource,
} from "@/hooks/useClientScenesResource.js";
import { logger } from "@/logger.js";
import {
  mapClientScenesToAutomationTemplates,
  type AutomationTemplateCatalog,
} from "@/settings/automationTemplateCatalog.js";
import { BUILTIN_SCHEDULED_AUTOMATION_TEMPLATES } from "@/settings/automationBuiltinTemplates.js";

export type AutomationTemplateCatalogState = AutomationTemplateCatalog & {
  loading: boolean;
};

export function useAutomationTemplates(
  clientScenesService: IClientScenesService,
): AutomationTemplateCatalogState {
  const { scenes, loading, error } = useClientScenesResource(clientScenesService);
  const catalog = useMemo(() => {
    const mapped = mapClientScenesToAutomationTemplates(scenes, isValidCronExpr);
    // 企业内网（Server-V2 未实现 client/scenes、或请求失败）时服务端没有任何
    // scheduled-task 场景；此时用内置模板兜底，避免自动化页只剩「无可用模板」。
    // 只要服务端下发了该场景（即使 items 为空或未通过校验），仍以服务端配置为准。
    const hasScheduledScene = scenes.some((scene) => scene.scene === "scheduled-task");
    if (hasScheduledScene) return mapped;
    return {
      ...mapped,
      scheduled: [...BUILTIN_SCHEDULED_AUTOMATION_TEMPLATES],
    };
  }, [scenes]);

  useEffect(() => {
    if (!error) return;
    if (isClientScenesBusinessError(error)) {
      logger.warn("[automation-templates] Client Scenes 返回失败，保留手动创建入口", {
        code: error.code,
        message: error.responseMessage,
      });
      return;
    }
    logger.warn("[automation-templates] Client Scenes 请求失败，保留手动创建入口", {
      error: error.message,
    });
  }, [error]);

  useEffect(() => {
    if (catalog.rejectedScheduledTemplateIds.length === 0) return;
    logger.warn("[automation-templates] 已拒绝标题为空或调度无法安全编辑的定时模板", {
      templateIds: catalog.rejectedScheduledTemplateIds,
    });
  }, [catalog.rejectedScheduledTemplateIds]);

  return {
    ...catalog,
    loading,
  };
}
