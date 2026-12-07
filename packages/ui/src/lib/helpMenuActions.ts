import type { IPlatformService } from "@zcode/shared";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type { FeedbackSubmitDraft } from "@/feedback/feedbackStore.js";
import { runExportLogsAction } from "@/lib/exportLogsAction.js";
import { resolveProductDocsUrl } from "@/lib/productDocs.js";
import { toast } from "@/components/ui/toast.js";

export interface HelpMenuActionHandlers {
  openIssueReport: () => Promise<void>;
  openVulnerabilityReport: () => Promise<void>;
  openProductDocs: () => void;
  exportLogs: () => void;
}

export function createHelpMenuActionHandlers({
  platform,
  intl,
  openSubmit,
  productDocsUrl,
}: {
  platform: Pick<IPlatformService, "captureWindowScreenshot" | "exportLogs" | "openExternal">;
  intl: IntlInstance;
  openSubmit: (draft?: FeedbackSubmitDraft) => void;
  /** 服务端下发的产品文档地址；null/缺省 = 未配置（提示而不跳转）。 */
  productDocsUrl?: string | null;
}): HelpMenuActionHandlers {
  return {
    openIssueReport: async () => {
      openSubmit({
        type: "bug",
        module: "其它",
        severity: "P2-中",
        includeLogs: true,
        screenshots: [],
      });
    },
    // 漏洞提交与问题上报走同一条本地工单链路，管理员在「反馈与需求」统一受理。
    openVulnerabilityReport: async () => {
      openSubmit({
        type: "bug",
        module: "其它",
        severity: "P1-高",
        includeLogs: true,
        screenshots: [],
      });
    },
    openProductDocs: () => {
      // 地址唯一来源是服务端策略；没有配置就明说，不再兜底跳官方站。
      const url = resolveProductDocsUrl(productDocsUrl ?? null);
      if (!url) {
        toast(intl.formatMessage({ id: "help.productDocs.notConfigured" }));
        return;
      }
      platform.openExternal(url);
    },
    exportLogs: () => {
      void runExportLogsAction(platform, intl);
    },
  };
}
