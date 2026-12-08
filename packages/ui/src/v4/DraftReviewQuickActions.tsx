import { useMemo, type CSSProperties } from "react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { reportPromptTemplateClick } from "@/lib/promptTemplateTelemetry.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import { resolveDraftSuggestedPromptText } from "@/v4/draftSuggestedPromptItems.js";
import {
  DraftSuggestedPromptIcon,
  type DraftSuggestedPromptItem,
} from "@/v4/ConversationDraftSuggestedPrompts.js";
import { getRecommendedPromptPool } from "@/v4/featureSuggestedPrompts.js";

/**
 * 草稿页的「文件审查」快捷入口，位于 composer 上方（问候语之后），对所有账号可见。
 *
 * 点击只做一件事：用 `requestComposerTextInsert` 把草稿**替换**为卡片预填的提示词
 * （与推荐池纯 prompt 路径同语义——预填不发送、替换而非追加）。
 * 审查卡正文以 `$<skill>` 技能引用开头、没有 `plugin://` 引用，不参与插件解析 /
 * Popover 流程，因此不需要 ConversationDraftSuggestedPromptsContainer 的插件状态机；
 * 但埋点与横排 chips 视觉与推荐池保持一致。
 *
 * 布局：横排 chip + `flex-wrap`——审查卡的产品语义是「5 类全部可见」，
 * 窄窗口换行而不是横向滚动隐藏入口。
 */
export function DraftReviewQuickActions({
  className,
  workspacePath,
  workspaceIdentity,
  isDesktop = false,
}: {
  className?: string;
  workspacePath: string;
  workspaceIdentity?: string;
  isDesktop?: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const platform = usePlatform();
  // 审查池是静态数据（reviewQuickActionPrompts），按模式取一次即可。
  const items = useMemo(() => getRecommendedPromptPool("review"), []);

  const handleSelect = (item: DraftSuggestedPromptItem) => {
    const label = resolveDraftSuggestedPromptText(item.label, locale);
    const prompt = resolveDraftSuggestedPromptText(item.prompt, locale);
    if (isDesktop) {
      // 埋点是旁路观测，不阻塞预填。
      void reportPromptTemplateClick(platform, {
        templateId: item.id,
        templateName: label,
        templatePrompt: prompt,
      });
    }
    useZCodeSessionStore
      .getState()
      .requestComposerTextInsert(workspacePath, prompt, workspaceIdentity);
  };

  if (items.length === 0) return null;

  return (
    <div
      data-v4-draft-review-quick-actions="true"
      // 与草稿态 composer 同宽（CONVERSATION_DRAFT_CONTENT_WIDTH_CLASS_NAME），保证左右对齐。
      className={cn("w-full max-w-2xl", className)}
    >
      <div className="px-1 pb-2 text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "chat.draft.review.heading" })}
      </div>
      <div className="flex flex-wrap gap-2">
        {items.map((item, index) => {
          const label = resolveDraftSuggestedPromptText(item.label, locale);
          return (
            <Button
              key={item.id}
              type="button"
              variant="outline"
              size="lg"
              data-draft-suggested-prompt={item.id}
              aria-label={label}
              title={label}
              onClick={() => handleSelect(item)}
              className="zcode-draft-prompt-waterfall h-8 min-w-0 justify-start gap-1.5 overflow-hidden rounded-lg px-3 text-left text-ui-caption font-normal leading-4.5 text-foreground"
              style={
                {
                  "--zcode-draft-prompt-waterfall-delay": `${index * 65}ms`,
                } as CSSProperties
              }
            >
              <span
                data-draft-suggested-prompt-icon="true"
                className="flex size-4 shrink-0 items-center justify-center text-foreground opacity-70 transition-opacity group-hover/button:opacity-100 motion-reduce:transition-none"
              >
                <DraftSuggestedPromptIcon name={item.iconName} />
              </span>
              <span
                data-draft-suggested-prompt-text="true"
                className="min-w-0 max-w-64 truncate text-ui-base text-foreground opacity-70 transition-opacity group-hover/button:opacity-100 motion-reduce:transition-none"
              >
                {label}
              </span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
