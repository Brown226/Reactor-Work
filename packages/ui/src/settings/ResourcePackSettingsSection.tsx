import { useCallback, useEffect, useState } from "react";
import type {
  ResourcePackError,
  ResourcePackProgress,
  ResourcePackRelease,
  ResourcePackSnapshot,
} from "@zcode/shared";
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
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Progress } from "@/components/ui/progress.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useReactorServer } from "@/hooks/useReactorServer.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatTime(value: string | null | undefined, locale: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

type InstallFeedback = { kind: "idle" } | { kind: "done" } | { kind: "error"; error: ResourcePackError };

/**
 * 设置页「资源管理」：展示本机资源包与安装记录，并从企业服务端下载安装。
 *
 * 边界：下载/校验/解压/替换全在 main 进程完成，这里只订阅进度与结果；
 * 服务端地址取自当前登录态，未登录时不发起任何请求。
 */
export function ResourcePackSettingsSection() {
  const platform = usePlatform();
  const port = platform.resourcePack;
  const { intl, locale } = useZCodeIntl();
  const { status: serverStatus } = useReactorServer();
  const serverUrl = serverStatus?.serverUrl?.trim() || null;

  const [snapshot, setSnapshot] = useState<ResourcePackSnapshot | null>(null);
  const [releases, setReleases] = useState<ResourcePackRelease[] | null>(null);
  const [listError, setListError] = useState(false);
  const [progress, setProgress] = useState<ResourcePackProgress | null>(null);
  const [feedback, setFeedback] = useState<InstallFeedback>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    if (!port) return;
    let active = true;
    void port.getState().then(
      (next) => {
        if (active) setSnapshot(next);
      },
      (error: unknown) => logger.warn("[resource-pack] 读取本机状态失败", { error }),
    );
    const dispose = port.onProgress((next) => {
      if (!active) return;
      setProgress(next);
      if (next === null) {
        void port.getState().then(
          (value) => {
            if (active) setSnapshot(value);
          },
          () => undefined,
        );
      }
    });
    return () => {
      active = false;
      dispose();
    };
  }, [port, refreshToken]);

  useEffect(() => {
    if (!port || !serverUrl) {
      setReleases(null);
      return;
    }
    let active = true;
    setListError(false);
    setReleases(null);
    void port.list(serverUrl).then(
      (result) => {
        if (!active) return;
        if (result.error) {
          setListError(true);
          setReleases([]);
          return;
        }
        setReleases(result.releases);
      },
      (error: unknown) => {
        logger.warn("[resource-pack] 读取服务端资源包失败", { error });
        if (active) {
          setListError(true);
          setReleases([]);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [port, serverUrl, refreshToken]);

  const installed = snapshot?.installed ?? null;
  const latest = releases?.[0] ?? null;

  const install = useCallback(async () => {
    if (!port || !serverUrl || !latest || busy) return;
    setBusy(true);
    setFeedback({ kind: "idle" });
    try {
      const result = await port.install({ baseUrl: serverUrl, release: latest });
      if ("error" in result) {
        setFeedback({ kind: "error", error: result.error });
      } else {
        setSnapshot({ installed: result.installed, progress: null, error: null });
        setFeedback({ kind: "done" });
        setRefreshToken((value) => value + 1);
      }
    } catch (error) {
      logger.warn("[resource-pack] 安装失败", { error });
      setFeedback({ kind: "error", error: "network" });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }, [busy, latest, port, serverUrl]);

  const uninstall = useCallback(async () => {
    if (!port) return;
    setBusy(true);
    try {
      await port.uninstall();
      setSnapshot({ installed: null, progress: null, error: null });
      setFeedback({ kind: "idle" });
    } catch (error) {
      logger.warn("[resource-pack] 卸载失败", { error });
      setFeedback({ kind: "error", error: "disk-space" });
    } finally {
      setBusy(false);
      setConfirmUninstall(false);
    }
  }, [port]);

  if (!port) {
    return (
      <div className="rounded-lg border border-border p-4 text-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.resourcePack.desktopOnly" })}
      </div>
    );
  }

  const percent =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.receivedBytes / progress.totalBytes) * 100))
      : 0;
  const phaseLabel = progress
    ? intl.formatMessage({ id: `settings.resourcePack.phase.${progress.phase}` })
    : null;
  const upToDate = Boolean(installed && latest && installed.version === latest.version);
  const installedAt = formatTime(installed?.installedAt, locale);
  const publishedAt = formatTime(latest?.publishedAt, locale);

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">
            {intl.formatMessage({ id: "settings.resourcePack.localTitle" })}
          </h3>
          <Badge variant={installed ? "secondary" : "outline"}>
            {intl.formatMessage({
              id: installed ? "settings.resourcePack.installed" : "settings.resourcePack.notInstalled",
            })}
          </Badge>
        </div>
        {installed ? (
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-foreground-subtle">
              {intl.formatMessage({ id: "settings.resourcePack.version" })}
            </dt>
            <dd className="text-foreground">{installed.version}</dd>
            <dt className="text-foreground-subtle">
              {intl.formatMessage({ id: "settings.resourcePack.size" })}
            </dt>
            <dd className="text-foreground">{formatBytes(installed.sizeBytes)}</dd>
            {installedAt ? (
              <>
                <dt className="text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.resourcePack.installedAt" })}
                </dt>
                <dd className="text-foreground">{installedAt}</dd>
              </>
            ) : null}
            <dt className="text-foreground-subtle">
              {intl.formatMessage({ id: "settings.resourcePack.location" })}
            </dt>
            <dd className="break-all text-foreground-subtle">{installed.root}</dd>
          </dl>
        ) : (
          <p className="mt-3 text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.resourcePack.notInstalledHint" })}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void port.reveal()}>
            {intl.formatMessage({ id: "settings.resourcePack.reveal" })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!installed || busy}
            onClick={() => setConfirmUninstall(true)}
          >
            {intl.formatMessage({ id: "settings.resourcePack.uninstall" })}
          </Button>
        </div>
      </section>

      <section className="rounded-lg border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">
            {intl.formatMessage({ id: "settings.resourcePack.serverTitle" })}
          </h3>
          {!serverUrl ? (
            <span className="text-xs text-foreground-subtle">
              {intl.formatMessage({ id: "settings.resourcePack.noServer" })}
            </span>
          ) : null}
        </div>
        {serverUrl && releases === null && !listError ? (
          <p className="mt-3 text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.resourcePack.loading" })}
          </p>
        ) : null}
        {serverUrl && listError ? (
          <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-sm text-destructive">
            <span>{intl.formatMessage({ id: "settings.resourcePack.loadFailed" })}</span>
            <Button size="sm" variant="outline" onClick={() => setRefreshToken((value) => value + 1)}>
              {intl.formatMessage({ id: "settings.resourcePack.retry" })}
            </Button>
          </div>
        ) : null}
        {serverUrl && releases && releases.length === 0 && !listError ? (
          <p className="mt-3 text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.resourcePack.empty" })}
          </p>
        ) : null}
        {latest ? (
          <div className="mt-3 space-y-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-foreground-subtle">
                {intl.formatMessage({ id: "settings.resourcePack.version" })}
              </dt>
              <dd className="text-foreground">{latest.version}</dd>
              <dt className="text-foreground-subtle">
                {intl.formatMessage({ id: "settings.resourcePack.size" })}
              </dt>
              <dd className="text-foreground">{formatBytes(latest.sizeBytes)}</dd>
              {publishedAt ? (
                <>
                  <dt className="text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.resourcePack.publishedAt" })}
                  </dt>
                  <dd className="text-foreground">{publishedAt}</dd>
                </>
              ) : null}
              {latest.notes?.trim() ? (
                <>
                  <dt className="text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.resourcePack.notes" })}
                  </dt>
                  <dd className="whitespace-pre-wrap text-foreground">{latest.notes}</dd>
                </>
              ) : null}
            </dl>
            <div className="flex flex-wrap items-center gap-2">
              {progress ? (
                <>
                  <Button size="sm" variant="outline" onClick={() => void port.cancel()}>
                    {intl.formatMessage({ id: "settings.resourcePack.cancel" })}
                  </Button>
                  <span className="text-xs text-foreground-subtle">
                    {phaseLabel} · {formatBytes(progress.receivedBytes)} /{" "}
                    {formatBytes(progress.totalBytes)}
                  </span>
                </>
              ) : (
                <Button size="sm" disabled={busy || upToDate} onClick={() => void install()}>
                  {intl.formatMessage({
                    id: installed
                      ? upToDate
                        ? "settings.resourcePack.upToDate"
                        : "settings.resourcePack.reinstall"
                      : "settings.resourcePack.install",
                  })}
                </Button>
              )}
            </div>
          </div>
        ) : null}
        {progress ? <Progress className="mt-3" value={percent} /> : null}
      </section>

      {feedback.kind === "done" ? (
        <p role="status" className="text-sm text-success-surface-foreground">
          {intl.formatMessage({ id: "settings.resourcePack.restartHint" })}
        </p>
      ) : null}
      {feedback.kind === "error" ? (
        <p role="alert" className="text-sm text-destructive">
          {intl.formatMessage({ id: `settings.resourcePack.error.${feedback.error}` })}
        </p>
      ) : null}

      <AlertDialog open={confirmUninstall} onOpenChange={setConfirmUninstall}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {intl.formatMessage({ id: "settings.resourcePack.uninstallConfirmTitle" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {intl.formatMessage({ id: "settings.resourcePack.uninstallConfirmBody" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {intl.formatMessage({ id: "settings.resourcePack.cancel" })}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void uninstall()}>
              {intl.formatMessage({ id: "settings.resourcePack.uninstall" })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
