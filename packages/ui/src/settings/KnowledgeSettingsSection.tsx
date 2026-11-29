/**
 * 知识库设置面板（设置 → 知识库）。
 *
 * ## 这里配什么
 *
 * 知识库的引擎部署在服务器（WeKnora），本端不跑解析/索引/检索，所以这里
 * 只配**连接信息**，不配引擎参数：
 *
 * | 设置 | 作用 |
 * | --- | --- |
 * | 服务地址（API 根） | WeKnora 的 `/api/v1` 地址 |
 * | 前端地址 | 可选；留空时由 API 根推导（去掉 `/api/v1`） |
 * | 连接状态 | 显示是否已配置，以及当前登录用户会被映射成谁 |
 *
 * ## 管理员凭据为什么不在这个页面
 *
 * 建号需要 WeKnora 的 SystemAdmin 账号。它是**部署级秘密**（一套 WeKnora 一份），
 * 不属于终端用户偏好；写进设置会随设置同步/导出泄漏。因此走环境变量
 * `REACTOR_KNOWLEDGE_ADMIN_EMAIL` / `_PASSWORD`，由部署方注入。
 * 这里只做「是否已配置」的提示，不收集密码。
 *
 * ## 与知识库页面的分工
 *
 * 设置页 = 应用级连接配置；知识库页面 = 内容浏览与检索。两者不重复。
 */
import { useCallback, useEffect, useState } from "react";
import { Database, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { toast } from "@/components/ui/toast.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useReactorServer } from "@/hooks/useReactorServer.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

interface KnowledgeSettingsSectionProps {
  isDesktop?: boolean;
}

/**
 * 把 API 根推导成前端地址。
 *
 * WeKnora 的默认部署是同域：前端在站点根、API 在 `/api/v1`。
 * 与主进程 `resolveWeKnoraConfig` 保持同一规则，避免两处结果不一致。
 */
export function deriveKnowledgeWebUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.replace(/\/api\/v1$/, "");
}

/** 粗校验：只要 http(s) 且非空即可。内网常是 http，不做强制 https。 */
export function isValidKnowledgeBaseUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true; // 空 = 清空配置，合法
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function KnowledgeSettingsSection({ isDesktop = false }: KnowledgeSettingsSectionProps) {
  // 本仓的 useZCodeIntl() 返回 { intl }，不是 intl 本身。
  const { intl } = useZCodeIntl();
  const { settings: appSettings, update: updateAppSettings } = useSettings();
  const enterpriseSession = useReactorServer();
  /** 平台服务：用于「测试连接」在宿主侧发探测请求（renderer 直连会被 CORS 挡住）。 */
  const platform = useOptionalPlatform();

  // 输入框是受控的本地草稿：只有点「保存」才写设置，避免边打字边落盘。
  const [baseUrlDraft, setBaseUrlDraft] = useState("");
  const [webUrlDraft, setWebUrlDraft] = useState("");
  const [saving, setSaving] = useState(false);
  /** 前端地址探测结果：区分「这是页面」与「这是 API」。 */
  const [probeResult, setProbeResult] = useState<{
    kind: "page" | "api" | "unreachable" | "unknown";
    message: string;
  } | null>(null);
  const [probing, setProbing] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  // 设置首次到达时灌入草稿；之后不再覆盖，否则用户输入会被后台刷新冲掉。
  useEffect(() => {
    if (hydrated || !appSettings) return;
    setBaseUrlDraft(appSettings.knowledgeBaseUrl ?? "");
    setWebUrlDraft(appSettings.knowledgeWebUrl ?? "");
    setHydrated(true);
  }, [appSettings, hydrated]);

  const persistedBaseUrl = appSettings?.knowledgeBaseUrl ?? "";
  const persistedWebUrl = appSettings?.knowledgeWebUrl ?? "";
  const dirty =
    baseUrlDraft.trim() !== persistedBaseUrl.trim() ||
    webUrlDraft.trim() !== persistedWebUrl.trim();
  const baseUrlValid = isValidKnowledgeBaseUrl(baseUrlDraft);
  // 前端地址必填：不能推导（前后端端口不同），留空时知识库打不开。
  const webUrlValid = webUrlDraft.trim().length > 0 && isValidKnowledgeBaseUrl(webUrlDraft);
  const canSave = baseUrlValid && webUrlValid && dirty;
  /**
   * 前端地址的展示值。
   *
   * **不再从服务地址推导**：WeKnora 的前端容器映射 80、后端映射 8080，
   * 端口不同，推导出来的地址会指向 API 根（页面里只显示一段 JSON 错误）。
   * 留空时这里只做提示，不假装有值。
   */
  const effectiveWebUrl = webUrlDraft.trim();

  const currentUser = enterpriseSession.status?.loggedIn
    ? enterpriseSession.status.user
    : null;
  // 与主进程 mapUidToWeKnoraIdentity 同规则，仅用于展示「会建成什么账号」。
  const mappedAccount = currentUser ? `reactor_${currentUser.uid}` : "";

  /**
   * 探测前端地址是不是真页面。
   *
   * 必须在宿主侧发请求（platform.probeKnowledgeWebUrl）：renderer 直连受 CORS
   * 限制，`no-cors` 又读不到响应体，无法区分「页面」与「API」。
   */
  const handleProbe = useCallback(async () => {
    const url = webUrlDraft.trim().replace(/\/+$/, "");
    if (!url) return;
    const probe = platform?.probeKnowledgeWebUrl;
    if (!probe) {
      setProbeResult({
        kind: "unknown",
        message: intl.formatMessage({ id: "settings.knowledge.probeUnavailable" }),
      });
      return;
    }
    setProbing(true);
    setProbeResult(null);
    try {
      const result = await probe({ url });
      setProbeResult({ kind: result.kind, message: result.message });
    } catch (error) {
      setProbeResult({
        kind: "unreachable",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setProbing(false);
    }
  }, [intl, platform, webUrlDraft]);

  const handleSave = useCallback(async () => {
    if (!baseUrlValid) {
      toast(intl.formatMessage({ id: "settings.knowledge.invalidUrl" }), { variant: "warning" });
      return;
    }
    setSaving(true);
    try {
      const nextBase = baseUrlDraft.trim().replace(/\/+$/, "");
      const nextWeb = webUrlDraft.trim().replace(/\/+$/, "");
      await updateAppSettings({
        // 空串即「清空配置」：schema 允许空串（不能用 min(1)，否则清不掉）。
        knowledgeBaseUrl: nextBase,
        knowledgeWebUrl: nextWeb,
      });
      setBaseUrlDraft(nextBase);
      setWebUrlDraft(nextWeb);
      toast(intl.formatMessage({ id: "settings.knowledge.saved" }), { variant: "success" });
    } catch (error) {
      logger.error("[knowledge-settings] 保存失败", error);
      toast(intl.formatMessage({ id: "settings.knowledge.saveFailed" }), { variant: "warning" });
    } finally {
      setSaving(false);
    }
  }, [baseUrlDraft, baseUrlValid, intl, updateAppSettings, webUrlDraft]);

  const label = (id: string) => intl.formatMessage({ id });

  if (!appSettings) {
    return (
      <div className="flex items-center gap-2 py-6 text-ui-sm text-foreground-subtle">
        <LoaderCircle className="size-4 animate-spin" aria-hidden />
        {label("settings.knowledge.loading")}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SettingsGroupCard>
        <SettingsRow
          searchId="settings.knowledge.baseUrl"
          controlLayout="wide"
          label={label("settings.knowledge.baseUrl")}
          description={label("settings.knowledge.baseUrlDescription")}
          control={
            <Input
              type="url"
              size="lg"
              value={baseUrlDraft}
              disabled={saving}
              placeholder="https://kb.example.com/api/v1"
              aria-label={label("settings.knowledge.baseUrl")}
              onChange={(event) => setBaseUrlDraft(event.target.value)}
              data-testid="knowledge-base-url-input"
            />
          }
        />

        <SettingsRow
          searchId="settings.knowledge.webUrl"
          controlLayout="wide"
          label={label("settings.knowledge.webUrl")}
          description={label("settings.knowledge.webUrlDescription")}
          detail={
            probeResult ? (
              <span
                className={
                  probeResult.kind === "page"
                    ? "text-ui-xs text-foreground-subtle"
                    : "text-ui-xs text-destructive"
                }
              >
                {probeResult.message}
              </span>
            ) : effectiveWebUrl ? (
              <code className="break-all rounded bg-surface px-1.5 py-0.5 text-ui-xs">
                {effectiveWebUrl}
              </code>
            ) : (
              <span className="text-ui-xs text-foreground-subtlest">
                {label("settings.knowledge.notConfigured")}
              </span>
            )
          }
          control={
            <div className="flex items-center gap-2">
              <Input
                type="url"
                size="lg"
                value={webUrlDraft}
                disabled={saving || probing}
                placeholder={label("settings.knowledge.webUrlPlaceholder")}
                aria-label={label("settings.knowledge.webUrl")}
                onChange={(event) => {
                  setWebUrlDraft(event.target.value);
                  // 地址一改，上次的探测结论就失效了，避免误导。
                  setProbeResult(null);
                }}
                data-testid="knowledge-web-url-input"
              />
              <Button
                size="lg"
                variant="ghost"
                disabled={probing || !webUrlDraft.trim()}
                onClick={() => void handleProbe()}
                data-testid="knowledge-web-url-probe"
              >
                {probing ? label("settings.knowledge.probing") : label("settings.knowledge.probe")}
              </Button>
            </div>
          }
        />

        <SettingsRow
          searchId="settings.knowledge.save"
          label={label("settings.knowledge.save")}
          description={
            !baseUrlValid
              ? label("settings.knowledge.invalidUrl")
              : !webUrlValid
                ? label("settings.knowledge.webUrlRequired")
                : dirty
                  ? label("settings.knowledge.unsavedHint")
                  : label("settings.knowledge.saveDescription")
          }
          control={
            <Button
              size="lg"
              variant="secondary"
              disabled={saving || !canSave}
              onClick={() => void handleSave()}
              data-testid="knowledge-save-button"
            >
              {saving ? label("settings.knowledge.saving") : label("settings.knowledge.save")}
            </Button>
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          label={
            <span className="flex items-center gap-2">
              <Database className="size-4 text-foreground-subtlest" aria-hidden />
              {label("settings.knowledge.status")}
            </span>
          }
          description={label("settings.knowledge.statusDescription")}
          detail={
            persistedBaseUrl ? (
              <span className="text-ui-xs text-foreground-subtle">
                {label("settings.knowledge.configured")}
              </span>
            ) : (
              <span className="text-ui-xs text-foreground-subtlest">
                {label("settings.knowledge.notConfigured")}
              </span>
            )
          }
          control={<span className="text-ui-sm text-foreground-subtle">{mappedAccount || "—"}</span>}
        />

        <SettingsRow
          label={label("settings.knowledge.adminCredentials")}
          description={label("settings.knowledge.adminCredentialsDescription")}
          control={<span className="text-ui-sm text-foreground-subtlest">env</span>}
        />
      </SettingsGroupCard>

      {isDesktop ? (
        <p className="px-1 text-ui-sm text-foreground-subtlest">
          {label("settings.knowledge.desktopHint")}
        </p>
      ) : null}
    </div>
  );
}
