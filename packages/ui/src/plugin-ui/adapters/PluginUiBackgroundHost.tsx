import { useEffect, useRef } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export function PluginUiBackgroundHost() {
  const platform = useOptionalPlatform();
  const services = useOptionalServices();
  const { locale } = useZCodeIntl();
  const latestLocale = useRef(locale);
  latestLocale.current = locale;
  useEffect(() => {
    if (!platform || !services) return;
    let disposed = false;
    let detach: (() => void) | undefined;
    // 后台插件 UI 宿主（page/AppBridge/MCP client）按需加载：无插件 UI 的启动首屏不解析整套 host runtime。
    void import("@/plugin-ui/adapters/pluginUiBackground.js")
      .then(({ attachPluginUiToolResults }) => {
        if (disposed) return;
        detach = attachPluginUiToolResults(services, platform, () => ({
          locale: latestLocale.current,
          theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
        }));
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      detach?.();
    };
  }, [platform, services]);
  return null;
}
