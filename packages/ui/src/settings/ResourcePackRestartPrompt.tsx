import { useEffect, useState } from "react";
import { DesktopCommandIds, type ResourcePackRestartNotice } from "@zcode/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 资源包装好后的「需要重启」提醒（应用级，挂在 Root 的 PlatformProvider 内）。
 *
 * 为什么放在根上而不是设置页：下载几百 MB 可能要好几分钟，用户早就切去聊天了；
 * 提示必须跟页面无关。这里只弹窗，不强制重启——点「立即重启」才走桌面命令 RelaunchApp。
 */
export function ResourcePackRestartPrompt() {
  const platform = usePlatform();
  const { intl } = useZCodeIntl();
  const port = platform.resourcePack;
  const [notice, setNotice] = useState<ResourcePackRestartNotice | null>(null);

  useEffect(() => {
    if (!port?.onRestartRequired) return;
    return port.onRestartRequired((next) => setNotice(next));
  }, [port]);

  if (!notice) return null;

  const name =
    notice.displayName?.trim() ||
    notice.component ||
    intl.formatMessage({ id: "settings.resourcePack.restartNameFallback" });

  const restart = () => {
    setNotice(null);
    void platform.executeDesktopCommand(DesktopCommandIds.RelaunchApp);
  };

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) setNotice(null);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {intl.formatMessage({ id: "settings.resourcePack.restartTitle" })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {intl.formatMessage({ id: "settings.resourcePack.restartBody" }, { name })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            {intl.formatMessage({ id: "settings.resourcePack.restartLater" })}
          </AlertDialogCancel>
          <AlertDialogAction onClick={restart}>
            {intl.formatMessage({ id: "settings.resourcePack.restartNow" })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
