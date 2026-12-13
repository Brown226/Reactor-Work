import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { ProviderModelDraftValues } from "@/settings/model-provider-section/ProviderModelMetadata.js";

/**
 * 重排序模型（rerank）专属编辑面板。
 *
 * 和 embedding 的区别在于它不产出向量，所以没有维度；它要的是"一次给多少候选、
 * 最多返回几条"。这些参数直接决定召回上限，和对话模型的上下文窗口毫无关系。
 */
export function ProviderRerankModelDialog({
  mode = "edit",
  open,
  draft,
  draftErrorMessage,
  onOpenChange,
  onDraftChange,
  onCommit,
  saving = false,
}: {
  mode?: "add" | "edit";
  open: boolean;
  draft: ProviderModelDraftValues;
  draftErrorMessage?: string | null;
  onOpenChange: (open: boolean) => void;
  onDraftChange: (patch: Partial<ProviderModelDraftValues>) => void;
  onCommit: () => boolean | Promise<boolean>;
  saving?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const title = intl.formatMessage({
    id:
      mode === "add"
        ? "settings.modelProvider.addRerankModel"
        : "settings.modelProvider.editRerankModel",
  });
  const commit = async () => {
    await onCommit();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {mode === "edit" ? (
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 p-0"
            aria-label={title}
            title={title}
          >
            <Pencil className="size-3.5 text-foreground-subtle" />
          </Button>
        </DialogTrigger>
      ) : null}
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {intl.formatMessage({ id: "settings.modelProvider.rerankDialogHint" })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.modelId" })}
            </label>
            <Input
              type="text"
              className="font-mono"
              value={draft.idValue}
              placeholder="BAAI/bge-reranker-v2-m3"
              onChange={(event) => onDraftChange({ idValue: event.target.value })}
            />
          </div>
          <div>
            <label className="mb-1 block text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.rerankTopN" })}
            </label>
            <Input
              type="text"
              inputMode="numeric"
              value={draft.topNValue}
              placeholder="10"
              onChange={(event) => onDraftChange({ topNValue: event.target.value })}
            />
            <p className="mt-1 text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.rerankTopNHint" })}
            </p>
          </div>
          <div>
            <label className="mb-1 block text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.batchSize" })}
            </label>
            <Input
              type="text"
              inputMode="numeric"
              value={draft.batchSizeValue}
              placeholder="32"
              onChange={(event) => onDraftChange({ batchSizeValue: event.target.value })}
            />
            <p className="mt-1 text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.modelProvider.batchSizeHint" })}
            </p>
          </div>
          {draftErrorMessage ? (
            <p className="text-ui-sm text-destructive">{draftErrorMessage}</p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button type="button" disabled={saving} onClick={() => void commit()}>
            {intl.formatMessage({ id: "common.save" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
