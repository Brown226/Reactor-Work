/**
 * 技能介绍弹层（专家·技能市场 M1，方案 §5.4 线框；M2 #2 扩展 SKILL.md 预览/附件清单/allowedTools）。
 *
 * 详情（正文/附件/allowedTools）在弹层打开时经 `detailLoader`（→ `GET /me/skills/:name`）按需拉取，
 * 加载/失败/空态由本组件局部 state 承担，不进全局 store；失败不影响目录条目本身展示。
 * 「试试这样用」示例词与「使用案例」块依赖服务端 listing 字段——当前 catalog 契约
 * （server-skills-market-types.ts §7-U7 已核对）暂无该字段，两块整块隐藏不伪造。
 */
import { useEffect, useState, type ReactNode } from "react";
import { Lightbulb, Paperclip, ScrollText, Star } from "lucide-react";
import type { ServerSkillCatalogItem, ServerSkillDetail } from "@zcode/shared";
import { formatBytes } from "@/resource-manager/resourceUsageView.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { SkillIcon } from "@/marketplace/SkillIcon.js";

export interface SkillDetailDialogProps {
  item: ServerSkillCatalogItem | null;
  busy: boolean;
  onClose: () => void;
  onInstall: (name: string) => void;
  onUninstall: (name: string) => void;
  onFavorite: (name: string, favorited: boolean) => void;
  /**
   * 「使用」通道（宿主支持时提供）：新建会话并预填 `$技能名` mention（不自动发送）。
   * 缺省或未安装时整块隐藏（与专家 starters 的可选通道同款）。
   */
  onUse?: (item: ServerSkillCatalogItem) => void;
  /**
   * 详情加载通道（宿主支持时提供）：失败向上抛，本组件展示失败态；
   * 缺省时三个详情块整块隐藏（与专家 starters 的可选通道同款）。
   */
  detailLoader?: (name: string) => Promise<ServerSkillDetail>;
}

type DetailState = "loading" | "ready" | "error";

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function SectionTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <h4 className="flex items-center gap-1.5 text-ui-base font-medium text-foreground">{icon}{children}</h4>
  );
}

export function SkillDetailDialog({
  item,
  busy,
  onClose,
  onInstall,
  onUninstall,
  onFavorite,
  onUse,
  detailLoader,
}: SkillDetailDialogProps) {
  const { intl } = useZCodeIntl();
  const [detail, setDetail] = useState<ServerSkillDetail | null>(null);
  const [detailState, setDetailState] = useState<DetailState>("loading");
  const [detailError, setDetailError] = useState<string | null>(null);

  const detailName = item?.name ?? null;
  useEffect(() => {
    if (!detailName || !detailLoader) return;
    let active = true;
    setDetail(null);
    setDetailState("loading");
    setDetailError(null);
    detailLoader(detailName)
      .then((next) => {
        if (active) {
          setDetail(next);
          setDetailState("ready");
        }
      })
      .catch((cause) => {
        if (active) {
          setDetailState("error");
          setDetailError(toMessage(cause));
        }
      });
    return () => {
      active = false;
    };
  }, [detailLoader, detailName]);

  const showDetailBlocks = Boolean(detailLoader);
  const detailReady = detailState === "ready" && detail !== null;

  return (
    <Dialog
      open={item !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {item ? (
        <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
          <div className="flex min-w-0 items-start gap-3 pr-8">
            <div
              aria-hidden="true"
              className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-background text-ui-lg text-foreground-subtle ring-1 ring-border"
            >
              <SkillIcon
                icon={item.icon}
                title={item.title}
                className="size-full object-cover"
                textClassName="text-ui-lg"
              />
            </div>
            <DialogHeader className="min-w-0 flex-1">
              <DialogTitle className="truncate text-ui-lg font-semibold">{item.title}</DialogTitle>
              <p className="font-mono text-ui-sm text-foreground-subtlest">{item.name}</p>
            </DialogHeader>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {item.installed ? (
              <>
                {onUse ? (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    disabled={busy}
                    onClick={() => onUse(item)}
                  >
                    {intl.formatMessage({ id: "marketplace.dialog.use" })}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => onUninstall(item.name)}
                >
                  {intl.formatMessage({ id: "marketplace.dialog.uninstall" })}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={busy}
                onClick={() => onInstall(item.name)}
              >
                {intl.formatMessage({ id: "marketplace.dialog.install" })}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              aria-pressed={item.favorited}
              title={intl.formatMessage({
                id: item.favorited
                  ? "marketplace.dialog.unfavorite"
                  : "marketplace.dialog.favorite",
              })}
              onClick={() => onFavorite(item.name, !item.favorited)}
            >
              <Star
                className={item.favorited ? "size-4 fill-current text-primary" : "size-4"}
                aria-hidden="true"
              />
            </Button>
          </div>

          <p className="text-ui-base text-foreground-subtle">
            {item.description || intl.formatMessage({ id: "marketplace.dialog.noDescription" })}
          </p>

          {item.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {item.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex min-h-5 items-center rounded-md bg-surface px-1.5 py-0.5 text-ui-sm text-foreground-subtle ring-1 ring-border"
                >
                  {tag}
                </span>
              ))}
            </div>
          ) : null}

          {/* 「💡 试试这样用」：服务端 catalog 暂无示例词字段（§7-U7），有则在此渲染（同专家 starters 行式样）。 */}
          {/* 「▦ 使用案例」（缩略图+标题+描述）：M3，待服务端补 listing 字段后再放开。 */}
          <div className="space-y-1.5 rounded-xl bg-surface p-3">
            <h4 className="flex items-center gap-1.5 text-ui-base font-medium text-foreground">
              <Lightbulb className="size-4 text-foreground-subtle" aria-hidden="true" />
              {intl.formatMessage({ id: "marketplace.dialog.baseInfo" })}
            </h4>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ui-sm">
              <dt className="text-foreground-subtlest">
                {intl.formatMessage({ id: "marketplace.dialog.version" })}
              </dt>
              <dd className="truncate font-mono text-foreground-subtle">{item.version || "—"}</dd>
              <dt className="text-foreground-subtlest">
                {intl.formatMessage({ id: "marketplace.dialog.source" })}
              </dt>
              <dd className="truncate text-foreground-subtle">
                {item.author || intl.formatMessage({ id: "marketplace.dialog.sourceValue" })}
              </dd>
              <dt className="text-foreground-subtlest">
                {intl.formatMessage({ id: "marketplace.dialog.category" })}
              </dt>
              <dd className="truncate text-foreground-subtle">{item.category || "—"}</dd>
              {detailReady && detail.allowedTools.length > 0 ? (
                <>
                  <dt className="text-foreground-subtlest">
                    {intl.formatMessage({ id: "marketplace.dialog.allowedTools" })}
                  </dt>
                  <dd className="break-all font-mono text-foreground-subtle">
                    {detail.allowedTools.join(", ")}
                  </dd>
                </>
              ) : null}
            </dl>
          </div>

          {showDetailBlocks ? (
            detailState === "loading" ? (
              <p className="text-ui-sm text-foreground-subtlest">
                {intl.formatMessage({ id: "marketplace.dialog.detailLoading" })}
              </p>
            ) : detailState === "error" ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive">
                {intl.formatMessage({ id: "marketplace.dialog.detailFailed" })}
                {detailError ? `：${detailError}` : ""}
              </div>
            ) : (
              <>
                {/* SKILL.md 正文预览：只读原文（pre 限高滚动）。
                    不引会话用的 markdown 渲染器（MessageResponse/Streamdown，带 mermaid/math/代码高亮与
                    React #185 崩溃边界）：SKILL.md 头部是 YAML frontmatter，原文预览更忠实且零新依赖。 */}
                <div className="space-y-1.5">
                  <SectionTitle
                    icon={<ScrollText className="size-4 text-foreground-subtle" aria-hidden="true" />}
                  >
                    {intl.formatMessage({ id: "marketplace.dialog.skillMd" })}
                  </SectionTitle>
                  {detailReady && detail.content ? (
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface p-3 font-mono text-ui-xs text-foreground-subtle">
                      {detail.content}
                    </pre>
                  ) : (
                    <p className="rounded-lg bg-surface px-3 py-3 text-center text-ui-sm text-foreground-subtlest">
                      {intl.formatMessage({ id: "marketplace.dialog.noContent" })}
                    </p>
                  )}
                </div>

                {/* 附件清单：仅文件名与体积（本期不做内容下载）。 */}
                <div className="space-y-1.5">
                  <SectionTitle
                    icon={<Paperclip className="size-4 text-foreground-subtle" aria-hidden="true" />}
                  >
                    {intl.formatMessage({ id: "marketplace.dialog.attachments" })}
                    {detailReady && detail.files.length > 0
                      ? ` (${detail.files.length} · ${formatBytes(detail.filesTotalBytes)})`
                      : ""}
                  </SectionTitle>
                  {detailReady && detail.files.length > 0 ? (
                    <ul className="space-y-1 rounded-lg bg-surface p-2">
                      {detail.files.map((file) => (
                        <li
                          key={file.path}
                          className="flex min-w-0 items-center justify-between gap-2 px-1 py-0.5"
                        >
                          <span className="min-w-0 truncate font-mono text-ui-xs text-foreground-subtle">
                            {file.path}
                          </span>
                          <span className="shrink-0 text-ui-xs text-foreground-subtlest">
                            {formatBytes(file.size)}
                            {file.executable
                              ? ` · ${intl.formatMessage({ id: "marketplace.dialog.executable" })}`
                              : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="rounded-lg bg-surface px-3 py-3 text-center text-ui-sm text-foreground-subtlest">
                      {intl.formatMessage({ id: "marketplace.dialog.noAttachments" })}
                    </p>
                  )}
                </div>
              </>
            )
          ) : null}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
