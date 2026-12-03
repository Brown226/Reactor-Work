import { Component, lazy, Suspense, useMemo, type ErrorInfo, type ReactNode } from "react";
import type { FileBinaryPreview } from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { decodeBase64ToArrayBuffer, type OfficeFilePreviewKind } from "@/lib/officeFilePreview.js";
import type { QuoteHighlightTarget } from "@/lib/quoteSearch.js";
import { logger } from "@/logger.js";

const LazyXlsxContent = lazy(async () => {
  const module = await import("@/previewPaneOfficeXlsxContent.js");
  return { default: module.PreviewPaneOfficeXlsxContent };
});

const LazyDocxContent = lazy(async () => {
  const module = await import("@/previewPaneOfficeDocxContent.js");
  return { default: module.PreviewPaneOfficeDocxContent };
});

const LazyLegacyDocContent = lazy(async () => {
  const module = await import("@/previewPaneOfficeLegacyDocContent.js");
  return { default: module.PreviewPaneOfficeLegacyDocContent };
});

class OfficePreviewErrorBoundary extends Component<
  {
    children: ReactNode;
    fallback: ReactNode;
    resetKey: string;
  },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logger.error("[PreviewPane] Office 预览组件渲染失败", {
      error: error.message,
      componentStack: info.componentStack ?? "",
    });
  }

  componentDidUpdate(previousProps: Readonly<{ resetKey: string }>) {
    if (this.state.hasError && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

function OfficePreviewLoading() {
  return (
    <div
      aria-busy="true"
      className="h-full min-h-0 w-full bg-background"
      data-office-preview-pending
    />
  );
}

function OfficePreviewErrorMessage({ children }: { children: ReactNode }) {
  return (
    <div className="p-3 text-ui-base text-destructive" role="alert">
      {children}
    </div>
  );
}

export function PreviewPaneOfficeContent({
  buffer: bufferProp,
  error,
  kind,
  loading,
  onOpenBrowserUrl,
  preview,
  quoteHighlight,
  resolvedTheme,
  sourcePath,
}: {
  /**
   * 直接给 ArrayBuffer 的入口。
   *
   * 知识库阅读器已经持有二进制（`fetch` 回来的 Blob），再走 base64 会多一次整文件
   * 同步编解码、大文件卡主线程，所以允许调用方直接传 buffer。传了它就忽略
   * `preview`；两个都没传按「加载中」处理，与原有分支一致。
   */
  buffer?: ArrayBuffer | null;
  error: string | null;
  kind: OfficeFilePreviewKind;
  loading: boolean;
  onOpenBrowserUrl?: (url: string) => void;
  preview: FileBinaryPreview | null;
  /** 审查定位：打开原件时标出这句原文（只有 docx 预览有 DOM 文本层可标） */
  quoteHighlight?: QuoteHighlightTarget;
  resolvedTheme: "light" | "dark";
  sourcePath: string;
}) {
  const { intl } = useZCodeIntl();
  const errorMessage = intl.formatMessage({
    id: "codeViewer.officeUnavailable",
  });
  const buffer = useMemo(
    () => bufferProp ?? (preview ? decodeBase64ToArrayBuffer(preview.dataBase64) : null),
    [bufferProp, preview],
  );

  if (loading || (!error && !buffer)) {
    return <OfficePreviewLoading />;
  }
  if (error || !buffer) {
    return <OfficePreviewErrorMessage>{error ?? errorMessage}</OfficePreviewErrorMessage>;
  }

  const fallback = <OfficePreviewErrorMessage>{errorMessage}</OfficePreviewErrorMessage>;

  return (
    <OfficePreviewErrorBoundary
      fallback={fallback}
      resetKey={`${kind}:${sourcePath}:${preview?.totalBytes ?? 0}`}
    >
      <Suspense fallback={<OfficePreviewLoading />}>
        {kind === "excel" ? (
          <LazyXlsxContent
            buffer={buffer}
            errorMessage={errorMessage}
            isDark={resolvedTheme === "dark"}
            onOpenBrowserUrl={onOpenBrowserUrl}
            sourcePath={sourcePath}
          />
        ) : kind === "docx" ? (
          <LazyDocxContent
            buffer={buffer}
            errorMessage={errorMessage}
            onOpenBrowserUrl={onOpenBrowserUrl}
            quoteHighlight={quoteHighlight}
            sourcePath={sourcePath}
          />
        ) : (
          <LazyLegacyDocContent
            buffer={buffer}
            errorMessage={errorMessage}
            onOpenBrowserUrl={onOpenBrowserUrl}
            sourcePath={sourcePath}
          />
        )}
      </Suspense>
    </OfficePreviewErrorBoundary>
  );
}
