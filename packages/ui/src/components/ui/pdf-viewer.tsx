"use client";

import type { HTMLAttributes, KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { Document, Page, pdfjs } from "react-pdf";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import "react-pdf/dist/Page/TextLayer.css";
// 用 Vite 的 worker 打包通道取 URL（而不是裸 ?url）：?url 在 dev 下指向未经过 worker
// 插件处理的 node_modules 原始文件，pdf.js 建 Worker 时会因模块/MIME 不匹配初始化失败，
// 表现为“PDF 加载失败”。Web 入口会提前覆盖为带垫片的自定义 worker，此处兜底供桌面端使用。
import pdfWorkerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";

import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import * as pdfZoom from "@/components/ui/usePdfZoomOverlay.js";
import { isAppleKeyboardPlatform } from "@/lib/keyboardShortcuts.js";
import { createPdfJsDocumentOptions } from "@/lib/pdfJsAssets.js";
import { scheduleReviewQuoteHighlight } from "@/lib/quoteHighlightDom.js";
import { ReviewQuoteCallout } from "@/review/ReviewQuoteCallout.js";
import { canAdoptReviewIssue } from "@/review/reviewFixRequest.js";
import { useReviewMarksStore } from "@/store/reviewMarksStore.js";
import { createQuotePageScan, type QuoteHighlightTarget } from "@/lib/quoteSearch.js";

// pdf.js 在模块加载时会把 workerSrc 预置成相对默认值；react-pdf 的 dist/index.js:12 更是在
// import 时就无条件写死 `pdfjs.GlobalWorkerOptions.workerSrc = "pdf.worker.mjs"`。所以不能只判空：
// 桌面端从未写过 workerSrc，会被这些「裸文件名」默认值蒙混过去，浏览器会去取 /pdf.worker.mjs
// （Vite 回 text/html），Worker 初始化失败，表现为「PDF 加载失败」。Web 入口会提前写入带
// Chromium 109 垫片的**绝对** worker URL，必须保留、不能覆盖。因此只在「空 或 仍是裸默认文件名」时，
// 才写入经 worker 插件打包好的 worker URL。
const PDF_JS_DEFAULT_WORKER_SRCS = new Set(["./pdf.worker.mjs", "pdf.worker.mjs"]);
const currentPdfWorkerSrc = pdfjs.GlobalWorkerOptions.workerSrc;
if (!currentPdfWorkerSrc || PDF_JS_DEFAULT_WORKER_SRCS.has(currentPdfWorkerSrc)) {
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;
}

// 与 service 层 readFileRange 的默认分段大小对齐，一次 range 请求对应一次 RPC 调用。
const RANGE_CHUNK_BYTES = 256 * 1024;

// ReportLab 的 STSong-Light 等 Type0 字体只声明预定义 CMap，PDF 内并未嵌入
// 字符映射；浏览器原生 PDF 预览自带该资源，而 PDF.js 必须显式传入 cMapUrl。
// 使用 Vite base 解析，Desktop 的 file:// 与 Web/手机远控的子路径部署都读取各自静态资源。
const DOCUMENT_OPTIONS = createPdfJsDocumentOptions(
  typeof import.meta.env?.BASE_URL === "string" ? import.meta.env.BASE_URL : "./",
  globalThis.location?.href ?? "http://localhost/",
);

// range 模式关闭整档预取与流式加载，保持“只拉需要的页”；模块级常量保证引用稳定，
// 避免 react-pdf 因 options 引用变化重新加载文档。
const RANGE_DOCUMENT_OPTIONS = {
  ...DOCUMENT_OPTIONS,
  disableAutoFetch: true,
  disableStream: true,
  rangeChunkSize: RANGE_CHUNK_BYTES,
};

export interface PdfViewerRangeSource {
  totalBytes: number;
  initialData?: Uint8Array;
  requestRange: (offset: number, length: number) => Promise<Uint8Array>;
}

export type PdfViewerSource = string | Blob | ArrayBuffer | Uint8Array | PdfViewerRangeSource;

function isPdfViewerRangeSource(source: PdfViewerSource): source is PdfViewerRangeSource {
  return (
    typeof source === "object" &&
    source !== null &&
    "requestRange" in source &&
    typeof (source as PdfViewerRangeSource).requestRange === "function"
  );
}

class PdfViewerRangeTransport extends pdfjs.PDFDataRangeTransport {
  private readonly rangeSource: PdfViewerRangeSource;
  private readonly onRequestError: (error: Error) => void;

  constructor(rangeSource: PdfViewerRangeSource, onRequestError: (error: Error) => void) {
    super(rangeSource.totalBytes, rangeSource.initialData ?? null);
    this.rangeSource = rangeSource;
    this.onRequestError = onRequestError;
  }

  override requestDataRange(begin: number, end: number): void {
    this.rangeSource
      .requestRange(begin, end - begin)
      .then((chunk) => {
        this.onDataRange(begin, chunk);
      })
      .catch((error: unknown) => {
        this.onRequestError(error instanceof Error ? error : new Error(String(error)));
      });
  }
}

export interface PdfViewerLabels {
  loading: string;
  loadError: string;
  noData: string;
  previousPage: string;
  nextPage: string;
  pageInput: string;
  zoomIn: string;
  zoomOut: string;
  /** 审查定位：片段在文本层里找不到时的提示（不许假装高亮） */
  quoteNotFound: string;
}

const DEFAULT_LABELS: PdfViewerLabels = {
  loading: "Loading PDF…",
  loadError: "Failed to load PDF",
  noData: "No PDF data",
  previousPage: "Previous page",
  nextPage: "Next page",
  pageInput: "Page number",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  quoteNotFound: "The passage was not found in the rendered text.",
};

export interface PdfViewerProps extends HTMLAttributes<HTMLDivElement> {
  source: PdfViewerSource;
  labels?: Partial<PdfViewerLabels>;
  onLoadError?: (error: Error) => void;
  /** 论文模式：文档加载后回传 pdf.js outline 树（未解析 dest）。 */
  onDocumentOutline?: (info: {
    pageCount: number;
    outline: Array<{ title?: string; dest?: unknown; items?: unknown }> | null;
    pdfDocument: PDFDocumentProxy;
  }) => void;
  /** 页码变化（论文侧栏同步高亮）。 */
  onPageNumberChange?: (page: number) => void;
  /** 外部跳页请求：id 变化时跳到 page（论文侧栏点大纲）。 */
  goToPageRequest?: { page: number; id: number };
  /**
   * 审查定位：把这段原文在 PDF 里标出来。
   *
   * PDF 一次只挂一页，所以分两步：先用 pdf.js 的文本抽取逐页找出这句话在第几页（跨页累计出现次数，
   * 与工具给的序号同口径），跳过去，再在那一页的**文本层**上画高亮（canvas 没有文本节点）。
   * 找不到就不画，只给一行提示 —— 标错位置比不标更误导复核者。
   */
  quoteHighlight?: QuoteHighlightTarget;
}

type PdfDocumentFile = string | Blob | { data: Uint8Array } | { range: PdfViewerRangeTransport };

function normalizePdfSource(
  source: Exclude<PdfViewerSource, PdfViewerRangeSource>,
): PdfDocumentFile {
  if (typeof source === "string" || source instanceof Blob) {
    return source;
  }

  // pdf.js 会把二进制数据 transfer 给 worker，导致原 buffer detached；
  // 复制一份，保证调用方复用同一份数据重新打开预览时不会报错。
  if (source instanceof ArrayBuffer) {
    return { data: new Uint8Array(source.slice(0)) };
  }
  return { data: new Uint8Array(source) };
}

export function PdfViewer({
  source,
  labels,
  onLoadError,
  onDocumentOutline,
  onPageNumberChange,
  goToPageRequest,
  quoteHighlight,
  className,
  ...props
}: PdfViewerProps) {
  const mergedLabels = { ...DEFAULT_LABELS, ...labels };
  const [numPages, setNumPages] = useState<number | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  // renderScale 是真正传给 <Page> 的值；displayScale 是用户看到的目标倍率，
  // 缩放手势期间只更新 displayScale（CSS transform 预览），停顿后再提交给 renderScale。
  const [renderScale, setRenderScale] = useState(pdfZoom.DEFAULT_SCALE);
  const [displayScale, setDisplayScale] = useState(pdfZoom.DEFAULT_SCALE);
  const [quotePage, setQuotePage] = useState<number | null>(null);
  const [quoteMissing, setQuoteMissing] = useState(false);
  const [quoteRange, setQuoteRange] = useState<Range | null>(null);
  const pdfDocumentRef = useRef<PDFDocumentProxy | null>(null);
  const calloutHostRef = useRef<HTMLDivElement | null>(null);
  const quoteMark = quoteHighlight?.mark;
  const quoteMarked = useReviewMarksStore((state) =>
    quoteMark ? Boolean(state.marks[quoteMark.key]) : false,
  );
  const toggleQuoteMark = useReviewMarksStore((state) => state.toggle);
  const onToggleQuoteMark = useCallback(() => {
    if (!quoteMark) return;
    toggleQuoteMark(quoteMark);
  }, [quoteMark, toggleQuoteMark]);

  const [pageIntrinsicSize, setPageIntrinsicSize] = useState<pdfZoom.PdfPageSize | null>(null);
  const [rangeError, setRangeError] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToTopRef = useRef(false);
  const displayScaleRef = useRef(pdfZoom.DEFAULT_SCALE);
  const renderScaleRef = useRef(pdfZoom.DEFAULT_SCALE);
  const pendingZoomAnchorRef = useRef<pdfZoom.PdfZoomAnchor | null>(null);
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;
  const { clearZoomOverlay, pageViewportRef, stageZoomOverlay } = pdfZoom.usePdfZoomOverlay();

  const rangeTransport = useMemo(() => {
    if (!isPdfViewerRangeSource(source)) {
      return null;
    }
    return new PdfViewerRangeTransport(source, (error) => {
      setRangeError(true);
      onLoadErrorRef.current?.(error);
    });
  }, [source]);

  const file = useMemo<PdfDocumentFile>(() => {
    if (rangeTransport) {
      return { range: rangeTransport };
    }
    return normalizePdfSource(source as Exclude<PdfViewerSource, PdfViewerRangeSource>);
  }, [rangeTransport, source]);

  useEffect(() => {
    return () => {
      // 文档切换/卸载时中止 range 传输，让 pdf.js 停止等待未完成的分段请求
      rangeTransport?.abort();
    };
  }, [rangeTransport]);

  useEffect(() => {
    setNumPages(null);
    setPageNumber(1);
    setPageInput("1");
    setRenderScale(pdfZoom.DEFAULT_SCALE);
    setDisplayScale(pdfZoom.DEFAULT_SCALE);
    setPageIntrinsicSize(null);
    setRangeError(false);
    displayScaleRef.current = pdfZoom.DEFAULT_SCALE;
    renderScaleRef.current = pdfZoom.DEFAULT_SCALE;
    pendingScrollToTopRef.current = false;
    pendingZoomAnchorRef.current = null;
    clearZoomOverlay();
  }, [clearZoomOverlay, file]);

  const goToPage = useCallback(
    (target: number) => {
      if (numPages === null) {
        return;
      }
      const clamped = Math.min(Math.max(1, Math.round(target)), numPages);
      setPageInput(String(clamped));
      if (clamped !== pageNumber) {
        clearZoomOverlay();
        setPageIntrinsicSize(null);
        pendingZoomAnchorRef.current = null;
        pendingScrollToTopRef.current = true;
        setPageNumber(clamped);
        onPageNumberChange?.(clamped);
      }
    },
    [clearZoomOverlay, numPages, onPageNumberChange, pageNumber],
  );

  useEffect(() => {
    if (!goToPageRequest) return;
    goToPage(goToPageRequest.page);
    // 只响应请求 id 变化，避免 page 数字依赖导致重复跳。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goToPageRequest?.id]);

  // ── 审查定位：先找出这句话在第几页，再跳过去 ────────────────────────
  // 逐页取 pdf.js 的文本内容，交给纯函数算页码（跨页累计序号，与工具给的序号同口径）。
  // PDF 一次只挂一页，所以「第几页」必须先在文档层算出来，DOM 侧才有东西可高亮。
  useEffect(() => {
    const quote = quoteHighlight?.quote;
    const pdfDocument = pdfDocumentRef.current;
    if (!quote || numPages === null || !pdfDocument) {
      setQuotePage(null);
      setQuoteMissing(false);
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      const scan = createQuotePageScan(quote, quoteHighlight?.occurrence ?? null);
      if (!scan) {
        setQuotePage(null);
        setQuoteMissing(true);
        return;
      }
      try {
        // 逐页抽取、命中即停：大文档（上百页）不必为了定位读完整本。
        for (let page = 1; page <= numPages; page += 1) {
          const content = await pdfDocument
            .getPage(page)
            .then((loaded: PDFPageProxy) => loaded.getTextContent());
          if (cancelled) return;
          const decided = scan.push(
            content.items.map((item) => ("str" in item ? item.str : "")).join(""),
          );
          if (decided !== null) {
            setQuotePage(decided);
            setQuoteMissing(false);
            return;
          }
        }
      } catch {
        if (!cancelled) {
          setQuotePage(null);
          setQuoteMissing(true);
        }
        return;
      }
      if (cancelled) return;
      const fallback = scan.result();
      setQuotePage(fallback);
      setQuoteMissing(fallback === null);
    })();
    return () => {
      cancelled = true;
    };
  }, [numPages, quoteHighlight?.focusRequestId, quoteHighlight?.occurrence, quoteHighlight?.quote]);

  useEffect(() => {
    if (quotePage === null) {
      return;
    }
    goToPage(quotePage);
  }, [goToPage, quotePage]);

  // 跳到目标页后再画高亮：PDF 的可见文字在**文本层**（canvas 没有文本节点），且只有当前页挂载。
  // 渲染是异步的，交给统一的带重试定位；找不到只提示，不假装标上。
  useEffect(() => {
    const quote = quoteHighlight?.quote;
    if (!quote || quotePage === null || pageNumber !== quotePage) {
      return undefined;
    }
    return scheduleReviewQuoteHighlight({
      getRoot: () => pageViewportRef.current,
      quote,
      occurrence: quoteHighlight?.occurrence ?? null,
      onSettled: (range) => {
        setQuoteRange(range);
        setQuoteMissing(range === null);
      },
    });
    // pageIntrinsicSize 进依赖：文本层的位置要等页面渲染完成、拿到真实尺寸才定下来。
  }, [
    pageIntrinsicSize,
    pageNumber,
    quoteHighlight?.focusRequestId,
    quoteHighlight?.occurrence,
    quoteHighlight?.quote,
    quotePage,
  ]);

  const handlePageRenderSuccess = useCallback(
    (completedScale: number, originalWidth: number, originalHeight: number) => {
      // react-pdf 的旧 render task 可能在新倍率提交后才回调，不能让旧回调提前移除覆盖层。
      if (Math.abs(completedScale - renderScaleRef.current) > 0.001) {
        return;
      }

      setPageIntrinsicSize((current) =>
        pdfZoom.resolvePdfPageSize(current, originalWidth, originalHeight),
      );
      clearZoomOverlay();
      const container = scrollContainerRef.current;
      const pendingScrollToTop = pendingScrollToTopRef.current;
      pendingScrollToTopRef.current = false;
      if (!container) {
        return;
      }
      if (pendingScrollToTop) {
        container.scrollTop = 0;
      }
    },
    [clearZoomOverlay],
  );

  const commitPageInput = useCallback(() => {
    const parsed = Number.parseInt(pageInput.trim(), 10);
    if (Number.isNaN(parsed)) {
      setPageInput(String(pageNumber));
      return;
    }
    goToPage(parsed);
  }, [goToPage, pageInput, pageNumber]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      // 页码输入框内保留方向键的光标语义
      if ((event.target as HTMLElement).tagName === "INPUT") {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goToPage(pageNumber - 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goToPage(pageNumber + 1);
      }
    },
    [goToPage, pageNumber],
  );

  const documentLoaded = numPages !== null;

  const zoomTo = useCallback(
    (target: number, pointer?: pdfZoom.PdfZoomPointer) => {
      const current = displayScaleRef.current;
      const next = pdfZoom.clampScale(target);
      if (next === current) {
        return;
      }
      const container = scrollContainerRef.current;
      const pageViewport = pageViewportRef.current;
      pendingZoomAnchorRef.current =
        container && pageViewport
          ? pdfZoom.capturePdfZoomAnchor(container, pageViewport, pointer)
          : null;
      displayScaleRef.current = next;
      setDisplayScale(next);
    },
    [pageViewportRef],
  );

  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    const container = scrollContainerRef.current;
    const pageViewport = pageViewportRef.current;
    pendingZoomAnchorRef.current = null;
    if (anchor && container && pageViewport) {
      // 缩放布局提交后再校正，跨越“居中 / 横向滚动”边界时也保持指针下的内容点稳定。
      pdfZoom.restorePdfZoomAnchor(container, pageViewport, anchor);
    }
  }, [displayScale, pageViewportRef]);

  // 手势停顿后把预览倍率一次性提交给 <Page> 重渲染；displayScale 每次变化都会重置计时器。
  useEffect(() => {
    if (displayScale === renderScale) {
      return;
    }
    const timer = window.setTimeout(() => {
      // react-pdf 会在 scale key 变化时卸载旧 canvas，并隐藏尚未绘制完成的新 canvas。
      // 提交前复制当前位图作为双缓冲覆盖层，直到新 canvas 的 onRenderSuccess 到达。
      const pageViewport = pageViewportRef.current;
      if (pageViewport) {
        stageZoomOverlay(pageViewport.offsetWidth, pageViewport.offsetHeight);
      }
      renderScaleRef.current = displayScale;
      setRenderScale(displayScale);
    }, pdfZoom.ZOOM_COMMIT_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [displayScale, renderScale, stageZoomOverlay]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !documentLoaded) {
      return;
    }

    const zoomWithAppleModifier = isAppleKeyboardPlatform();
    const handleWheelZoom = (event: WheelEvent) => {
      // macOS 绑定 command，其余平台（Windows/Linux）绑定 ctrl
      const zoomModifierPressed = zoomWithAppleModifier ? event.metaKey : event.ctrlKey;
      if (!zoomModifierPressed) {
        return;
      }
      // 修饰键 + 滚轮独占为缩放手势，不再滚动页面内容
      event.preventDefault();
      if (event.deltaY === 0) {
        return;
      }
      zoomTo(
        displayScaleRef.current * Math.exp(-event.deltaY * pdfZoom.WHEEL_ZOOM_SENSITIVITY),
        event,
      );
    };

    // React 的 onWheel 委托在 root 上是 passive 监听，preventDefault 不生效；
    // 这里直接挂非 passive 的原生监听，避免缩放时页面同时滚动。
    container.addEventListener("wheel", handleWheelZoom, { passive: false });
    return () => {
      container.removeEventListener("wheel", handleWheelZoom);
    };
  }, [documentLoaded, zoomTo]);

  const controlsDisabled = numPages === null;
  const zoomPercent = Math.round(displayScale * 100);
  const zoomPreviewScale = displayScale / renderScale;
  const pageDisplaySize = pdfZoom.getPdfPageDisplaySize(pageIntrinsicSize, displayScale);
  const pagePreviewStyle = pdfZoom.getPdfPagePreviewStyle(
    pageDisplaySize !== undefined,
    zoomPreviewScale,
  );

  return (
    <div
      ref={calloutHostRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className={cn("relative flex h-full min-h-0 flex-col outline-none", className)}
      {...props}
    >
      <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto w-max p-4">
          {quoteMissing ? (
            <div className="mb-3 rounded border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-ui-sm">
              {mergedLabels.quoteNotFound}
            </div>
          ) : null}
          {rangeError ? (
            <div className="p-3 text-ui-base text-destructive">{mergedLabels.loadError}</div>
          ) : (
            <div ref={pageViewportRef} className="relative" style={pageDisplaySize}>
              <div style={pagePreviewStyle}>
                <Document
                  file={file}
                  options={rangeTransport ? RANGE_DOCUMENT_OPTIONS : DOCUMENT_OPTIONS}
                  onLoadSuccess={(document) => {
                    // 审查定位要逐页取文本（先算出片段在第几页），所以留下文档代理。
                    pdfDocumentRef.current = document;
                    setNumPages(document.numPages);
                    const clamped = Math.min(pageNumber, document.numPages);
                    setPageNumber(clamped);
                    setPageInput(String(clamped));
                    if (onDocumentOutline) {
                      void document
                        .getOutline()
                        .then((outline) => {
                          onDocumentOutline({
                            pageCount: document.numPages,
                            outline: (outline as Array<{
                              title?: string;
                              dest?: unknown;
                              items?: unknown;
                            }>) ?? null,
                            pdfDocument: document,
                          });
                        })
                        .catch(() => {
                          onDocumentOutline({
                            pageCount: document.numPages,
                            outline: null,
                            pdfDocument: document,
                          });
                        });
                    }
                  }}
                  onLoadError={onLoadError}
                  loading={
                    <div className="p-3 text-ui-base text-foreground-subtle">
                      {mergedLabels.loading}
                    </div>
                  }
                  error={
                    <div className="p-3 text-ui-base text-destructive">
                      {mergedLabels.loadError}
                    </div>
                  }
                  noData={
                    <div className="p-3 text-ui-base text-foreground-subtle">
                      {mergedLabels.noData}
                    </div>
                  }
                >
                  <Page
                    pageNumber={pageNumber}
                    scale={renderScale}
                    renderAnnotationLayer={false}
                    onRenderSuccess={(page) =>
                      handlePageRenderSuccess(
                        page.width / page.originalWidth,
                        page.originalWidth,
                        page.originalHeight,
                      )
                    }
                    className="shadow-md"
                  />
                </Document>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-center gap-1 border-t border-border px-2 py-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={mergedLabels.previousPage}
          disabled={controlsDisabled || pageNumber <= 1}
          onClick={() => goToPage(pageNumber - 1)}
        >
          <ChevronLeftIcon />
        </Button>
        <div className="flex items-center gap-1 text-ui-base text-foreground-subtle">
          <input
            value={pageInput}
            inputMode="numeric"
            disabled={controlsDisabled}
            aria-label={mergedLabels.pageInput}
            onChange={(event) => setPageInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitPageInput();
              }
            }}
            onBlur={commitPageInput}
            className="h-6 w-10 rounded-md border border-input-border bg-input px-1 text-center text-ui-base text-foreground outline-none transition-colors hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused disabled:pointer-events-none disabled:opacity-50"
          />
          <span>/ {numPages ?? "-"}</span>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={mergedLabels.nextPage}
          disabled={controlsDisabled || numPages === null || pageNumber >= numPages}
          onClick={() => goToPage(pageNumber + 1)}
        >
          <ChevronRightIcon />
        </Button>

        <div className="mx-1 h-4 w-px bg-border" />

        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={mergedLabels.zoomOut}
          disabled={controlsDisabled || displayScale <= pdfZoom.MIN_SCALE}
          onClick={() => zoomTo(displayScale - pdfZoom.ZOOM_STEP)}
        >
          <ZoomOutIcon />
        </Button>
        <span className="w-11 text-center text-ui-base text-foreground-subtle tabular-nums">
          {zoomPercent}%
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={mergedLabels.zoomIn}
          disabled={controlsDisabled || displayScale >= pdfZoom.MAX_SCALE}
          onClick={() => zoomTo(displayScale + pdfZoom.ZOOM_STEP)}
        >
          <ZoomInIcon />
        </Button>
      </div>
      {/* 定位卡挂在**不滚动**的外层：不跟着 PDF 滚动，也不吃页面缩放 */}
      <ReviewQuoteCallout
        range={quoteRange}
        note={quoteHighlight?.note}
        hostRef={calloutHostRef}
        marked={quoteMarked}
        {...(quoteMark && canAdoptReviewIssue(quoteMark) ? { onToggleMarked: onToggleQuoteMark } : {})}
        onDismiss={() => setQuoteRange(null)}
      />
    </div>
  );
}
