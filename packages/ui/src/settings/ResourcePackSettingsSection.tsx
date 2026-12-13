import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  InstalledResourcePack,
  ResourcePackError,
  ResourcePackProgressEvent,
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

interface PackRow {
  component: string;
  release: ResourcePackRelease | null;
  installed: InstalledResourcePack | null;
}

/**
 * 设置页「资源管理」：按组件展示本机安装状态与服务器可用版本。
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
  const [progress, setProgress] = useState<ResourcePackProgressEvent | null>(null);
  const [feedback, setFeedback] = useState<InstallFeedback>({ kind: "idle" });
  const [busyComponent, setBusyComponent] = useState<string | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    if (!port) return;
    let active = true;
    const load = () => {
      void port.getState().then(
        (next) => {
          if (active) setSnapshot(next);
        },
        (error: unknown) => logger.warn("[resource-pack] 读取本机状态失败", { error }),
      );
    };
    load();
    const dispose = port.onProgress((event) => {
      if (!active) return;
      setProgress(event.progress ? event : null);
      if (event.progress === null) {
        setBusyComponent(null);
        load();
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

  const rows = useMemo<PackRow[]>(() => {
    const installedByComponent = new Map(
      (snapshot?.packs ?? []).map((pack) => [pack.component, pack.installed] as const),
    );
    const next: PackRow[] = [];
    for (const release of releases ?? []) {
      const component = release.component ?? "";
      next.push({
        component,
        release,
        installed: installedByComponent.get(component) ?? null,
      });
      installedByComponent.delete(component);
    }
    // 只在本机存在的组件（离线安装，或服务端已下架）。
    for (const [component, installed] of installedByComponent) {
      next.push({ component, release: null, installed: installed ?? null });
    }
    return next;
  }, [releases, snapshot]);

  const install = useCallback(
    async (release: ResourcePackRelease) => {
      if (!port || !serverUrl || busyComponent !== null) return;
      const component = release.component ?? "";
      setBusyComponent(component);
      setFeedback({ kind: "idle" });
      try {
        const result = await port.install({ baseUrl: serverUrl, release });
        if ("error" in result) {
          setFeedback({ kind: "error", error: result.error });
        } else {
          setFeedback({ kind: "done" });
          setRefreshToken((value) => value + 1);
        }
      } catch (error) {
        logger.warn("[resource-pack] 安装失败", { component, error });
        setFeedback({ kind: "error", error: "network" });
      } finally {
        setBusyComponent(null);
        setProgress(null);
      }
    },
    [busyComponent, port, serverUrl],
  );

  const uninstall = useCallback(async () => {
    if (!port || confirmUninstall === null) return;
    const component = confirmUninstall;
    setBusyComponent(component);
    try {
      await port.uninstall(component);
      setRefreshToken((value) => value + 1);
      setFeedback({ kind: "idle" });
    } catch (error) {
      logger.warn("[resource-pack] 卸载失败", { component, error });
      setFeedback({ kind: "error", error: "disk-space" });
    } finally {
      setBusyComponent(null);
      setConfirmUninstall(null);
    }
  }, [confirmUninstall, port]);

  if (!port) {
    return (
      <div className="rounded-lg border border-border p-4 text-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.resourcePack.desktopOnly" })}
      </div>
    );
  }

  const phaseLabel = progress
    ? intl.formatMessage({ id: `settings.resourcePack.phase.${progress.progress!.phase}` })
    : null;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">
            {intl.formatMessage({ id: "settings.resourcePack.localTitle" })}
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
        {serverUrl && releases && rows.length === 0 && !listError ? (
          <p className="mt-3 text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.resourcePack.empty" })}
          </p>
        ) : null}

        <ul className="mt-3 space-y-3">
          {rows.map((row) => {
            const component = row.component;
            const activeProgress = progress?.component === component ? progress.progress : null;
            const percent =
              activeProgress && activeProgress.totalBytes > 0
                ? Math.min(100, Math.round((activeProgress.receivedBytes / activeProgress.totalBytes) * 100))
                : 0;
            const name =
              row.release?.displayName ||
              row.installed?.displayName ||
              (component
                ? component
                : intl.formatMessage({ id: "settings.resourcePack.legacyComponent" }));
            const description = row.release?.description || row.release?.notes || null;
            const upToDate = Boolean(
              row.installed && row.release && row.installed.version === row.release.version,
            );
            const busy = busyComponent === component;
            const installedAt = formatTime(row.installed?.installedAt, locale);
            return (
              <li key={component || "legacy"} className="rounded-md border border-border/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">{name}</p>
                    {description ? (
                      <p className="mt-0.5 whitespace-pre-wrap text-xs text-foreground-subtle">
                        {description}
                      </p>
                    ) : null}
                  </div>
                  <Badge variant={row.installed ? "secondary" : "outline"}>
                    {intl.formatMessage({
                      id: row.installed
                        ? "settings.resourcePack.installed"
                        : "settings.resourcePack.notInstalled",
                    })}
                  </Badge>
                </div>

                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                  <dt className="text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.resourcePack.version" })}
                  </dt>
                  <dd className="text-foreground">
                    {row.installed?.version ?? "—"}
                    {row.release && row.release.version !== row.installed?.version
                      ? ` → ${row.release.version}`
                      : ""}
                  </dd>
                  <dt className="text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.resourcePack.size" })}
                  </dt>
                  <dd className="text-foreground">
                    {formatBytes(row.release?.sizeBytes ?? row.installed?.sizeBytes ?? 0)}
                  </dd>
                  {installedAt ? (
                    <>
                      <dt className="text-foreground-subtle">
                        {intl.formatMessage({ id: "settings.resourcePack.installedAt" })}
                      </dt>
                      <dd className="text-foreground">{installedAt}</dd>
                    </>
                  ) : null}
                </dl>

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {activeProgress ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => void port.cancel()}>
                        {intl.formatMessage({ id: "settings.resourcePack.cancel" })}
                      </Button>
                      <span className="text-xs text-foreground-subtle">
                        {phaseLabel} · {formatBytes(activeProgress.receivedBytes)} /{" "}
                        {formatBytes(activeProgress.totalBytes)}
                      </span>
                    </>
                  ) : row.release ? (
                    <Button
                      size="sm"
                      disabled={busy || upToDate}
                      onClick={() => void install(row.release!)}
                    >
                      {intl.formatMessage({
                        id: row.installed
                          ? upToDate
                            ? "settings.resourcePack.upToDate"
                            : "settings.resourcePack.reinstall"
                          : "settings.resourcePack.install",
                      })}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void port.reveal(component)}
                  >
                    {intl.formatMessage({ id: "settings.resourcePack.reveal" })}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!row.installed || busy}
                    onClick={() => setConfirmUninstall(component)}
                  >
                    {intl.formatMessage({ id: "settings.resourcePack.uninstall" })}
                  </Button>
                </div>
                {activeProgress ? <Progress className="mt-2" value={percent} /> : null}
              </li>
            );
          })}
        </ul>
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

      <AlertDialog
        open={confirmUninstall !== null}
        onOpenChange={(open) => setConfirmUninstall(open ? confirmUninstall : null)}
      >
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
