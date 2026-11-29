import { useState } from "react";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

export function ProactiveSuggestionsSetting() {
  const { intl } = useZCodeIntl();
  const { settings, update } = useSettings();
  const isOfficeMode = useIsOfficeMode();
  const [saving, setSaving] = useState(false);
  const setSuggestions = async (enabled: boolean) => {
    setSaving(true);
    try {
      await update({ proactiveSuggestionsEnabled: enabled });
    } catch (error) {
      logger.warn("[settings] 更新主动任务推荐失败", { error: String(error) });
      toast(intl.formatMessage({ id: "chat.officeSuggestions.saveError" }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      searchId="chat.officeSuggestions.setting"
      label={intl.formatMessage({ id: "chat.officeSuggestions.setting" })}
      description={intl.formatMessage({ id: "chat.officeSuggestions.settingDescription" })}
      control={
        <Switch
          // 与推荐池门控同口径：仅显式 false 算关；undefined（从未设置）视为默认开，
          // 否则开关显示关、首页却显示主动推荐池，两处状态互相矛盾。
          checked={isOfficeMode && settings?.proactiveSuggestionsEnabled !== false}
          disabled={!isOfficeMode || saving || !settings}
          onCheckedChange={setSuggestions}
          aria-label={intl.formatMessage({ id: "chat.officeSuggestions.setting" })}
        />
      }
    />
  );
}
