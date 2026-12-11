/**
 * 技能介绍弹层（专家·技能市场 M1，方案 §5.4 线框）。
 *
 * 只展示目录条目与「基本信息」（含 allowedTools）；SKILL.md 正文预览和附件清单
 * 不在弹层展示。allowedTools 经 `detailLoader`（→ `GET /me/skills/:name`）按需拉取，
 * 失败时整行隐藏，不影响条目本身。
 */
import { useEffect, useState } from "react";
import { Lightbulb, Star } from "lucide-react";
import type { ServerSkillCatalogItem, ServerSkillDetail } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  collectEntryCategories,
  resolveMarketplaceCategoryLabelId,
} from "@/marketplace/categories.js";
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
   * 允许工具来源（宿主支持时提供）：只用于「允许工具」一行；失败时整行隐藏。
   */
  detailLoader?: (name: string) => Promise<ServerSkillDetail>;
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
  // 标签等价于分类：详情只显示一份合并后的分类集合，同一批值不重复出现。
  const categories = item ? collectEntryCategories(item.category, item.tags) : [];
  const formatCategory = (value: string): string => {
    const labelId = resolveMarketplaceCategoryLabelId(value);
    return labelId ? intl.formatMessage({ id: labelId }) : value;
  };

  const detailName = item?.name ?? null;
  useEffect(() => {
    if (!detailName || !detailLoader) return;
    let active = true;
    setDetail(null);
    detailLoader(detailName)
      .then((next) => {
        if (active) setDetail(next);
      })
      .catch(() => {
        if (active) setDetail(null);
      });
    return () => {
      active = false;
    };
  }, [detailLoader, detailName]);

  const detailReady = detail !== null;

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
              <dd className="flex flex-wrap gap-1.5">
                {categories.length > 0 ? (
                  categories.map((value) => (
                    <span
                      key={value}
                      className="inline-flex min-h-5 items-center rounded-md bg-surface px-1.5 py-0.5 text-ui-sm text-foreground-subtle ring-1 ring-border"
                    >
                      {formatCategory(value)}
                    </span>
                  ))
                ) : (
                  "—"
                )}
              </dd>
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

        </DialogContent>
      ) : null}
    </Dialog>
  );
}
