import type { CSSProperties, MouseEvent, ReactElement, ReactNode, RefObject } from "react";
import {
  Component,
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
// [Reactor 本地定制] 数学渲染（上游 DS-Bot 0.4.3 的 KaTeX 能力）。
// 两个包早已在 `packages/ui/package.json` 里，只是 Rakazo 的插件列表没启用它们，
// 于是 `$...$` 只会被当普通文本——`math-render.js` 的定界符归一化白做。
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { unified } from "unified";
import type { HastNode } from "./table-utils.js";
import "./markdown.web.css";
import "./markdown-table.css";
import { droppedTableHtmlText } from "./rakazoShims.js";
import { cssVariableName, pageIconBars } from "./rakazoShims.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  CopyTextFallback,
  useCopyText,
} from "./rakazoUiWeb.jsx";
import { CheckIcon, CopyIcon, GlobeIcon, ImageIcon } from "./icons.js";
import type { ChatMarkdownProps } from "./markdown.js";
import {
  closeUnterminatedFence,
  inlineMarkdownImageSrc,
  isProseFence,
  LinkFaviconsPausedContext,
  linkFaviconOrigin,
  linkLabel,
  markdownLinkDisplayParts,
  markdownLinkNeedsPrompt,
  markdownLinkSite,
  markdownFileTarget,
  markdownMentionId,
  markdownPageId,
  markRemoteImageLoaded,
  plainTextLinkParts,
  RemoteImagesContext,
  remoteImageRenders,
  remoteMarkdownImage,
  sanitizeMarkdownUrl,
  useLinkFavicon,
} from "./markdown.js";
import { useMarkdownCopy } from "./markdown-copy.js";
import { useMarkdownLinkCopy, useMarkdownLinkTrust } from "./markdown-link-prompt.js";
import { MarkdownTable, MarkdownTableSourceContext } from "./markdown-table.js";
import { isMermaidFence, mermaidSvgImage } from "./mermaid.js";
import { useMermaidSvg } from "./mermaid.web.js";
// [Reactor 本地定制] 从上游 DS-Bot 0.4.3 吸收的代码高亮（按语言懒加载 highlight.js）。
import { useHighlightedCode } from "@/bot/vendor/ds-bot-client/code-highlight.js";
// [Reactor 本地定制] 从上游 DS-Bot 0.4.3 吸收的图片灯箱。
import { ImageLightbox } from "@/bot/vendor/ds-bot-client/image-lightbox.js";
// [Reactor 本地定制] 文件/文件夹引用 chip（上游 0.4.3 `file-references.js`）。
import { FileRefChip, remarkFileReferences } from "@/bot/vendor/ds-bot-client/file-references.js";
import { PAGE_ICON } from "./page-icon.js";

function preserveSkippedTableText() {
  return (tree: HastNode) => {
    const walk = (node: HastNode, inTableCell = false) => {
      const insideCell = inTableCell || node.tagName === "th" || node.tagName === "td";
      if (!node.children) return;
      node.children = node.children.flatMap((child) => {
        if (insideCell && child.type === "raw") {
          const value = droppedTableHtmlText(child.value ?? "");
          return value === null ? child : { type: "text", value };
        }
        walk(child, insideCell);
        return child;
      });
    };
    walk(tree);
  };
}

function CopyButton({ read, label }: { read: () => string; label: string }) {
  const copy = useMarkdownCopy();
  const [copied, copyText, copyFailed, resetCopy, failedText] = useCopyText();

  return (
    <>
      <button
        type="button"
        className="rk-chat-markdown-copy"
        onClick={() => copyText(read())}
        aria-label={copied ? copy.copied : label}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
      <CopyTextFallback
        open={copyFailed}
        onOpenChange={resetCopy}
        text={failedText}
        label={label}
      />
    </>
  );
}

function CodeBlock({
  copyable,
  prose,
  highlightedHtml,
  language,
  children,
  ...props
}: React.ComponentPropsWithoutRef<"pre"> & {
  copyable: boolean;
  prose: boolean;
  /** [Reactor 本地定制] 高亮后的 HTML；为空表示不着色，按原文渲染。 */
  highlightedHtml?: string;
  /** 识别到的语言，用于 `data-language` 与测试断言。 */
  language?: string;
}) {
  const copy = useMarkdownCopy();
  const preRef = useRef<HTMLPreElement>(null);
  // The parser ends a fence's code with a newline the author didn't write.
  const readCode = useCallback(() => (preRef.current?.textContent ?? "").replace(/\n$/, ""), []);

  // [Reactor 本地定制] 有高亮结果时用 `dangerouslySetInnerHTML` 塞入 token span。
  // 安全性：HTML 来自 highlight.js 的转义输出（它会对代码做 escape），
  // 不是用户可控的原始 HTML，与上游同一用法。
  const highlighted = !prose && typeof highlightedHtml === "string" && highlightedHtml !== "";
  return (
    <div className="rk-chat-markdown-pre-wrap">
      {highlighted ? (
        <pre
          {...props}
          ref={preRef}
          data-language={language || undefined}
          // eslint-disable-next-line react/no-danger -- 见上方安全性说明
          dangerouslySetInnerHTML={{ __html: highlightedHtml }}
        />
      ) : (
        <pre {...props} className={prose ? "rk-chat-markdown-pre-prose" : undefined} ref={preRef}>
          {children}
        </pre>
      )}
      {copyable ? <CopyButton read={readCode} label={copy.copyCode} /> : null}
    </div>
  );
}

/** Original markdown while streaming, before any display-only closing fence is appended. */
const StreamingSourceContext = createContext<string | undefined>(undefined);

function codeElement(node: MarkdownHast | undefined) {
  return node?.children?.find((child) => child.tagName === "code");
}

function codeText(code: MarkdownHast | undefined) {
  return (code?.children ?? []).map((child) => child.value ?? "").join("");
}

/** The language a fence names, or "" when it names none. */
function fenceLanguage(node: MarkdownHast | undefined): string {
  const classNames = codeElement(node)?.properties?.className;
  const language = Array.isArray(classNames)
    ? classNames.find((name) => typeof name === "string" && name.startsWith("language-"))
    : undefined;
  return typeof language === "string" ? language.slice("language-".length) : "";
}

/** The source of a ```mermaid fence, or undefined for any other block. */
function mermaidFenceSource(node: MarkdownHast | undefined): string | undefined {
  const code = codeElement(node);
  if (!isMermaidFence(fenceLanguage(node))) {
    return undefined;
  }
  const source = codeText(code);
  return source.trim() ? source.trimEnd() : undefined;
}

function MermaidDiagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const copy = useMarkdownCopy();
  const svg = useMermaidSvg(source);
  const readSource = useCallback(() => source, [source]);
  const image = svg ? mermaidSvgImage(svg) : undefined;
  // Rendering, or source Mermaid cannot draw: the code block keeps the content readable.
  if (!image) return fallback;
  return (
    <div className="rk-chat-markdown-pre-wrap">
      <figure className="rk-chat-markdown-diagram" data-testid="chat-diagram">
        {/* An image, not inline SVG: nothing in a diagram can script or style the page. */}
        <img
          src={image.src}
          width={image.width}
          height={image.height}
          alt={image.alt}
          style={{ "--rk-diagram-width": `${image.width}px` } as CSSProperties}
        />
      </figure>
      <CopyButton read={readSource} label={copy.copyDiagramSource} />
    </div>
  );
}

function MarkdownPre({
  node,
  ...props
}: React.ComponentPropsWithoutRef<"pre"> & { node?: MarkdownHast }) {
  const streamingSource = useContext(StreamingSourceContext);
  const diagram = mermaidFenceSource(node);
  const language = fenceLanguage(node);
  // Prose an author wrote in a fence reads as prose; code keeps the monospaced font.
  const prose = diagram === undefined && isProseFence(language);
  const source = codeText(codeElement(node));
  // [Reactor 本地定制] 代码高亮（上游 DS-Bot 0.4.3 `code-highlight.js`）。
  //
  // 只在**有语言、非 prose、非 mermaid** 时启用：没有语言标注的围栏无法判断语法，
  // 猜错比不着色更糟；prose 围栏是作者当散文写的，高亮会打乱阅读。
  // hook 必须在所有分支之前调用（React 规则），所以这里无条件调用、结果按条件用。
  const highlighted = useHighlightedCode(
    prose || diagram !== undefined ? "" : source,
    language,
  );
  // An empty fence has nothing to copy.
  const codeBlock = (
    <CodeBlock
      {...props}
      copyable={/\S/.test(source)}
      prose={prose}
      highlightedHtml={highlighted ?? undefined}
      language={language}
    />
  );
  if (diagram === undefined) return codeBlock;
  // Parser offsets identify the fence inside quotes and lists too. Inspect the original source,
  // since a display-only closing fence must never trigger a diagram render.
  if (streamingSource !== undefined) {
    const start = node?.position?.start?.offset;
    const end = node?.position?.end?.offset;
    const fence = start === undefined ? "" : streamingSource.slice(start, end);
    const opening = fence.match(/^(`{3,}|~{3,})/);
    const lastLine = fence.slice(fence.lastIndexOf("\n") + 1);
    const closing = lastLine.match(/^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})[ \t]*$/);
    if (
      !fence.includes("\n") ||
      !opening?.[1] ||
      !closing?.[1] ||
      opening[1][0] !== closing[1][0] ||
      closing[1].length < opening[1].length
    ) {
      return codeBlock;
    }
  }
  return <MermaidDiagram source={diagram} fallback={codeBlock} />;
}

type EnclosingLink = false | "open" | "rejected";

const InsideLinkContext = createContext<EnclosingLink>(false);

const ConfirmLinkContext = createContext<(url: string) => void>(() => undefined);

function pageOrigin() {
  if (typeof window === "undefined") return null;
  const origin = window.location.origin;
  return origin && origin !== "null" ? origin : null;
}

function holdExternalLink(
  event: MouseEvent<HTMLAnchorElement>,
  request: (url: string) => void,
  trustedSites: readonly string[],
) {
  if (event.button !== 0 && event.button !== 1) return;
  const destination = event.currentTarget.href;
  if (!destination || !markdownLinkNeedsPrompt(destination, pageOrigin(), trustedSites)) return;
  event.preventDefault();
  request(destination);
}

function ExternalLinkUrl({ url }: { url: string }) {
  const parts = markdownLinkDisplayParts(url);
  if (!parts) return url;
  return (
    <>
      {parts.before}
      <strong className="font-semibold">{parts.host}</strong>
      {parts.after}
    </>
  );
}

function openExternalLink(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

function ExternalLinkAlert({ url, onDismiss }: { url: string; onDismiss: () => void }) {
  const copy = useMarkdownLinkCopy();
  const { trust } = useMarkdownLinkTrust();
  const site = trust ? markdownLinkSite(url) : undefined;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader className="place-items-start text-left">
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription className="break-all text-left text-foreground">
            <ExternalLinkUrl url={url} />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{copy.cancel}</AlertDialogCancel>
          {trust && site ? (
            <AlertDialogAction
              variant="outline"
              className="h-auto min-h-8 shrink whitespace-normal break-all"
              onClick={() => {
                openExternalLink(url);
                trust(url);
                onDismiss();
              }}
            >
              {copy.alwaysOpen(site)}
            </AlertDialogAction>
          ) : null}
          <AlertDialogAction
            onClick={() => {
              openExternalLink(url);
              onDismiss();
            }}
          >
            {copy.open}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function useExternalLinkConfirm() {
  const [url, setUrl] = useState<string | null>(null);
  const request = useCallback((destination: string) => {
    setUrl(destination);
  }, []);
  const dialog = url ? <ExternalLinkAlert url={url} onDismiss={() => setUrl(null)} /> : null;
  return { request, dialog };
}

/** Opens a link the way a chat link opens: through the prompt unless it is in-app or trusted. */
export function useExternalLinkOpener(): { open: (url: string) => void; dialog: ReactNode } {
  const { request, dialog } = useExternalLinkConfirm();
  const { sites } = useMarkdownLinkTrust();
  const open = useCallback(
    (url: string) => {
      if (markdownLinkNeedsPrompt(url, pageOrigin(), sites)) request(url);
      else openExternalLink(url);
    },
    [request, sites],
  );
  return { open, dialog };
}

/** Sends clicks on links drawn inside an element, such as a chart's SVG, through the prompt. */
export function useLinkPrompt(container: RefObject<HTMLElement | null>): ReactNode {
  const { open, dialog } = useExternalLinkOpener();
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const hold = (event: globalThis.MouseEvent) => {
      if (event.button !== 0 && event.button !== 1) return;
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      const href = anchor && element.contains(anchor) ? anchor.getAttribute("href") : null;
      if (!href) return;
      event.preventDefault();
      open(new URL(href, document.baseURI).href);
    };
    element.addEventListener("click", hold);
    element.addEventListener("auxclick", hold);
    return () => {
      element.removeEventListener("click", hold);
      element.removeEventListener("auxclick", hold);
    };
  }, [container, open]);
  return dialog;
}

function ConfirmableAnchor({ href, ...props }: React.ComponentPropsWithoutRef<"a">) {
  const request = useContext(ConfirmLinkContext);
  const { sites } = useMarkdownLinkTrust();
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(event) => holdExternalLink(event, request, sites)}
      onAuxClick={(event) => holdExternalLink(event, request, sites)}
    />
  );
}

type MarkdownHast = {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: MarkdownHast[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

function hastString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function linkHost(href: string): string {
  try {
    return new URL(href).host || href;
  } catch {
    return href;
  }
}

function soleRemoteImage(node: MarkdownHast | undefined):
  | {
      href: string;
      host: string;
      alt?: string;
      title?: string;
    }
  | undefined {
  const parts = (node?.children ?? []).filter((child) => {
    if (child.type === "text") return Boolean(child.value?.trim());
    return child.type === "element";
  });
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only?.tagName !== "img") return undefined;
  const remote = remoteMarkdownImage(hastString(only.properties?.src) ?? "");
  if (!remote) return undefined;
  return {
    ...remote,
    alt: hastString(only.properties?.alt),
    title: hastString(only.properties?.title),
  };
}

function RemoteImageButton({
  image,
  alt,
  title,
  onLoad,
}: {
  image: { href: string; host: string };
  alt?: string;
  title?: string;
  onLoad: () => void;
}) {
  return (
    <button
      type="button"
      className="rk-chat-markdown-image"
      title={title}
      onClick={() => {
        markRemoteImageLoaded(image.href);
        onLoad();
      }}
    >
      <ImageIcon />
      {alt ? <span>{alt}</span> : null}
      <span className="rk-chat-markdown-image-host">{image.host}</span>
    </button>
  );
}

/**
 * [Reactor 本地定制] 内联图 + 点击打开灯箱（上游 DS-Bot 0.4.3 `image-lightbox.js`）。
 *
 * 为什么单独一个组件：`ImageLightbox` 自己有 open 状态与 Esc 栈，必须挂在每张图
 * 自己的 hook 上；直接写在 `MarkdownImage` 里会让「是否打开」混进那个组件的
 * 一堆条件分支，违反 hooks 规则。
 *
 * 为什么只对内联图（data: / blob:）启用：远端图走的是 `RemoteImageButton` 的
 * 二次确认流程（用户点一下才加载），语义不同，不混在一起。
 */
function InlineImageWithLightbox({
  src,
  alt,
  title,
}: {
  src: string;
  alt?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <img
        src={src}
        alt={alt ?? ""}
        title={title}
        loading="lazy"
        className="rk-chat-markdown-zoomable"
        role="button"
        tabIndex={0}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      />
      {open ? (
        <ImageLightbox open src={src} alt={alt} caption={title} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function MarkdownImage({ src = "", alt, title }: { src?: string; alt?: string; title?: string }) {
  const enclosingLink = useContext(InsideLinkContext);
  const loadRemote = useContext(RemoteImagesContext);
  const remote = remoteMarkdownImage(src);
  // Bumping this redraws after a tap. Whether the image shows is read from the current URL.
  const [, setRevision] = useState(0);
  const rejectedLink = enclosingLink === "rejected";
  if (inlineMarkdownImageSrc(src)) {
    // [Reactor 本地定制] 内联图（data: / blob:）点击打开灯箱。
    // 用上游 DS-Bot 0.4.3 的 `ImageLightbox`：它做的是「原图铺满 + Esc 关闭」，
    // 而消息里的缩略图常被压到 200px，看不清截图内容。
    return <InlineImageWithLightbox src={src} alt={alt} title={title} />;
  }
  if (remote && remoteImageRenders(remote.href, loadRemote, rejectedLink)) {
    return (
      <img
        src={remote.href}
        alt={alt ?? ""}
        title={title}
        loading="lazy"
        referrerPolicy="no-referrer"
      />
    );
  }
  if (!remote || enclosingLink !== false) return alt || remote?.host || src;
  return (
    <RemoteImageButton
      image={remote}
      alt={alt}
      title={title}
      onLoad={() => setRevision((revision) => revision + 1)}
    />
  );
}

function LinkedRemoteImage({
  href,
  image,
  alt,
  title,
}: {
  href: string;
  image: { href: string; host: string };
  alt?: string;
  title?: string;
}) {
  const loadRemote = useContext(RemoteImagesContext);
  const [, setRevision] = useState(0);
  if (remoteImageRenders(image.href, loadRemote, false)) {
    return (
      <ConfirmableAnchor href={href}>
        <img
          src={image.href}
          alt={alt ?? ""}
          title={title}
          loading="lazy"
          referrerPolicy="no-referrer"
        />
      </ConfirmableAnchor>
    );
  }
  return (
    <span className="rk-chat-markdown-linked-image">
      <RemoteImageButton
        image={image}
        alt={alt}
        title={title}
        onLoad={() => setRevision((revision) => revision + 1)}
      />
      <ConfirmableAnchor href={href}>{linkHost(href)}</ConfirmableAnchor>
    </span>
  );
}

/** The label when it is plain text, the only kind that can be a bare URL. */
function hastText(node: MarkdownHast | undefined): string | undefined {
  const children = node?.children ?? [];
  if (!children.every((child) => child.type === "text")) return undefined;
  return children.map((child) => child.value ?? "").join("");
}

function hastHasImage(node: MarkdownHast | undefined): boolean {
  return (node?.children ?? []).some((child) => child.tagName === "img" || hastHasImage(child));
}

function LinkFavicon({ href }: { href: string }) {
  const { icon, unusable } = useLinkFavicon(href);
  return (
    <span
      aria-hidden="true"
      className={icon ? "rk-chat-link-tile rk-chat-link-tile-icon" : "rk-chat-link-tile"}
    >
      {icon ? (
        <img
          src={icon}
          alt=""
          draggable={false}
          onLoad={(event) => {
            // A 1×1 image is a tracking pixel, not an icon.
            const image = event.currentTarget;
            if (image.naturalWidth <= 1 || image.naturalHeight <= 1) unusable();
          }}
          onError={unusable}
        />
      ) : (
        <GlobeIcon />
      )}
    </span>
  );
}

/** A link to a website, drawn with its site icon before the label. */
function WebsiteLink({
  href,
  children,
  className,
  ...props
}: React.ComponentPropsWithoutRef<"a"> & { href: string; children: ReactNode }) {
  return (
    <ConfirmableAnchor
      {...props}
      href={href}
      className={className ? `rk-chat-link ${className}` : "rk-chat-link"}
    >
      <LinkFavicon href={href} />
      {/* bdi: direction characters in a label cannot reorder the text around the link. */}
      <bdi className="rk-chat-link-label">{children}</bdi>
    </ConfirmableAnchor>
  );
}

function MarkdownAnchor({
  node,
  ...props
}: React.ComponentPropsWithoutRef<"a"> & { node?: MarkdownHast }) {
  const loadRemote = useContext(RemoteImagesContext);
  const {
    renderMention,
    onOpenPage: openPage,
    onOpenFile,
    onRevealFolder,
  } = useContext(InlineChipsContext);
  const href = typeof props.href === "string" ? props.href : "";
  // [Reactor 本地定制] 文件/文件夹引用 chip（上游 DS-Bot 0.4.3 `file-references.js`）。
  // `remarkFileReferences` 把正文里无歧义的路径转成 `dsb-file://<encoded>` 链接，
  // 这里把它渲染成可点击 chip。放在 pageId / mentionId 之前：文件链接是最具体的一种，
  // 不该被后面的通用链接分支抢走。
  const fileTarget = markdownFileTarget(href);
  if (fileTarget) {
    return (
      <FileRefChip
        // `FileRefChip` 读的是上游的 `FileRefTarget` 形状（含 `display`）。
        // 这里把精简版补成完整版：`display` 用解析出的路径本身，
        // 行号已在 `markdownFileTarget` 里拆出来了。
        target={{ ...fileTarget, display: href ? decodeURIComponent(href.slice("dsb-file://".length)) : fileTarget.path }}
        label={hastText(node)}
        onOpenFile={onOpenFile}
        onRevealFolder={onRevealFolder}
      />
    );
  }
  const pageId = markdownPageId(href);
  if (pageId) {
    return (
      <PageChip pageId={pageId} openPage={openPage}>
        {props.children}
      </PageChip>
    );
  }
  const mentionId = markdownMentionId(href);
  if (mentionId) {
    const name = hastText(node) ?? "";
    return renderMention?.(mentionId, name) ?? <span>{props.children}</span>;
  }
  const image = href ? soleRemoteImage(node) : undefined;
  if (image && !remoteImageRenders(image.href, loadRemote, false)) {
    return <LinkedRemoteImage href={href} image={image} alt={image.alt} title={image.title} />;
  }
  // urlTransform blanks unsafe URLs. Keep their text without a link that opens the app again.
  const opens = Boolean(props.href);
  const text = hastText(node);
  const link =
    opens && linkFaviconOrigin(href) && !hastHasImage(node) ? (
      <WebsiteLink {...props} href={href}>
        {text === undefined ? props.children : linkLabel(text, href)}
      </WebsiteLink>
    ) : opens ? (
      <ConfirmableAnchor {...props} />
    ) : (
      <span>{props.children}</span>
    );
  return (
    <InsideLinkContext.Provider value={opens ? "open" : "rejected"}>
      {link}
    </InsideLinkContext.Provider>
  );
}

function PageChip({
  pageId,
  openPage,
  children,
}: {
  pageId: string;
  openPage: ((pageId: string) => void) | undefined;
  children: ReactNode;
}) {
  return openPage ? (
    <button type="button" className="rk-chat-page-chip" onClick={() => openPage(pageId)}>
      <PageIcon className="rk-chat-page-chip-icon" />
      <span className="rk-chat-page-chip-title">{children}</span>
    </button>
  ) : (
    <span>{children}</span>
  );
}

/** What a chip in the text does: a mention's rendering, and opening a linked page. */
const InlineChipsContext = createContext<
  Pick<ChatMarkdownProps, "renderMention" | "onOpenPage" | "onOpenFile" | "onRevealFolder">
>({});

/** The page icon (see `PAGE_ICON`), sized by its container. */
export function PageIcon({ className }: { className?: string }) {
  const { width: w, height: h, radius: r, foldX, foldY } = PAGE_ICON;
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${w} ${h}`} className={className}>
      <path
        d={`M${r} 0.25H${foldX}L${w - 0.25} ${foldY}V${h - r}A${r - 0.25} ${r - 0.25} 0 0 1 ${w - r} ${h - 0.25}H${r}A${r - 0.25} ${r - 0.25} 0 0 1 0.25 ${h - r}V${r}A${r - 0.25} ${r - 0.25} 0 0 1 ${r} 0.25Z`}
        fill="var(--page-icon-sheet)"
        stroke="var(--page-icon-edge)"
        strokeWidth="0.5"
      />
      <path
        d={`M${foldX} 0.25L${w - 0.25} ${foldY}H${foldX + 2}A2 2 0 0 1 ${foldX} ${foldY - 2}Z`}
        fill="var(--page-icon-fold)"
      />
      {PAGE_ICON.lines.map((line) => (
        <rect
          key={line.y}
          x={line.x}
          y={line.y}
          width={line.width}
          height={line.height}
          rx={line.height / 2}
          fill={`var(${cssVariableName(line.token)})`}
        />
      ))}
      {PAGE_ICON.bars.map((bar, index) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={bar.y}
          width={PAGE_ICON.barWidth}
          height={bar.height}
          rx={PAGE_ICON.barWidth / 2}
          fill={pageIconBars[index]}
        />
      ))}
    </svg>
  );
}

const components: Components = {
  a: MarkdownAnchor,
  img({ node: _node, src, alt, title }) {
    return (
      <MarkdownImage src={typeof src === "string" ? src : undefined} alt={alt} title={title} />
    );
  },
  pre: MarkdownPre,
  table({ node, children, ...props }) {
    return (
      <MarkdownTable node={node} tableProps={props}>
        {children}
      </MarkdownTable>
    );
  },
};

type PlainTextState = { text: string; failed: boolean };

/** The parser recurses, so a pathological message can exhaust the stack; show it as plain text. */
class PlainTextOnFailure extends Component<{ text: string; children: ReactNode }, PlainTextState> {
  override state = { text: this.props.text, failed: false };

  static getDerivedStateFromProps(props: { text: string }, state: PlainTextState) {
    return props.text === state.text ? null : { text: props.text, failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? (
      <p className="whitespace-pre-wrap">{this.props.text}</p>
    ) : (
      this.props.children
    );
  }
}

export function LinkifiedText({
  children,
  onOpenPage,
}: {
  children: string;
  onOpenPage?: (pageId: string) => void;
}) {
  const { request, dialog } = useExternalLinkConfirm();
  return (
    <ConfirmLinkContext.Provider value={request}>
      {plainTextLinkParts(children).map((part, index) =>
        part.type === "text" ? (
          part.value
        ) : part.type === "page" ? (
          <PageChip key={index} pageId={part.pageId} openPage={onOpenPage}>
            {part.value}
          </PageChip>
        ) : linkFaviconOrigin(part.href) ? (
          <WebsiteLink key={index} href={part.href} className="rk-chat-link-in-bubble">
            {linkLabel(part.value, part.href)}
          </WebsiteLink>
        ) : (
          <ConfirmableAnchor key={index} href={part.href} className="underline">
            {part.value}
          </ConfirmableAnchor>
        ),
      )}
      {dialog}
    </ConfirmLinkContext.Provider>
  );
}

// [Reactor 本地定制] 启用数学解析：`remarkMath` 把 `$...$` / `$$...$$` 解析成 math 节点，
// `rehypeKatex` 再把它们渲染成 KaTeX HTML。顺序要求：remarkMath 必须在 remarkGfm 之后
// （GFM 的表格/删除线先分词，math 不与之冲突），rehypeKatex 在 rehype 阶段执行。
//
// `remarkFileReferences` 把正文里的文件路径转成 `dsb-file://` 链接（上游 0.4.3）。
// 放在最后：它只处理 `text` 节点，前面的解析器把代码/公式/链接切出去后，
// 剩下的才是真正的散文文本，误判最少。
const remarkPlugins = [remarkGfm, remarkMath, remarkFileReferences];
const rehypePlugins = [preserveSkippedTableText, rehypeKatex];

// MarkdownImage decides what an image source may do, so it receives the source as written.
function urlTransform(url: string, key: string) {
  // [Reactor 本地定制] `dsb-file://` 必须放行：它是文件引用 chip 的内部协议
  // （由 `remarkFileReferences` 生成、`MarkdownAnchor` 消费），不是真实可导航的 URL。
  // 不放行时 `sanitizeMarkdownUrl` 会把它清成空串，`MarkdownAnchor` 拿到的 href 是空，
  // chip 就退化成纯文本 span —— 这正是第一版接线「插件生效了但 chip 不出现」的原因。
  return key === "src" || markdownMentionId(url) || markdownPageId(url) || markdownFileTarget(url)
    ? url
    : (sanitizeMarkdownUrl(url, true) ?? "");
}

function renderMarkdown(source: string) {
  return ReactMarkdown({
    children: source,
    components,
    remarkPlugins,
    rehypePlugins,
    skipHtml: true,
    urlTransform,
  });
}

// Parsing is most of the cost of drawing a message, and opening a chat again draws every message
// again. The output depends only on the source, so finished text is parsed once. The cache is
// bounded by total text, and long documents are not kept.
const renderedSources = new Map<string, ReactElement>();
const RENDERED_TEXT_LIMIT = 2_000_000;
const CACHED_SOURCE_LIMIT = 50_000;
let renderedTextLength = 0;

function renderFinishedMarkdown(source: string) {
  if (source.length > CACHED_SOURCE_LIMIT) return renderMarkdown(source);
  let rendered = renderedSources.get(source);
  if (rendered) {
    renderedSources.delete(source);
  } else {
    rendered = renderMarkdown(source);
    renderedTextLength += source.length;
  }
  renderedSources.set(source, rendered);
  for (const oldest of renderedSources.keys()) {
    if (renderedTextLength <= RENDERED_TEXT_LIMIT) break;
    renderedSources.delete(oldest);
    renderedTextLength -= oldest.length;
  }
  return rendered;
}

const MarkdownBlock = memo(function MarkdownBlock({
  source,
  streaming,
}: {
  source: string;
  streaming: boolean;
}) {
  const parsed = streaming ? closeUnterminatedFence(source) : source;
  return (
    <StreamingSourceContext.Provider value={streaming ? source : undefined}>
      <MarkdownTableSourceContext.Provider value={parsed}>
        {streaming ? renderMarkdown(parsed) : renderFinishedMarkdown(parsed)}
      </MarkdownTableSourceContext.Provider>
    </StreamingSourceContext.Provider>
  );
});

// A block is keyed by its kind and how many of that kind precede it, as react-markdown keys
// elements, so a table keeps its sort, page and dialog when text before it changes.
type SourceBlock = { start: number; source: string; type: string; key: string };
type SplitSource = { text: string; blocks: SourceBlock[] };

const blockParser = unified().use(remarkParse).use(remarkGfm);
// Link and footnote definitions apply to the whole document, so such text is never split.
const definition = /\]:/;

/**
 * Top-level blocks of streamed text. Appended text can still change the last block, or join the
 * one before it (a list continued after a blank line), so only those two are parsed again.
 */
function splitSource(text: string, previous: SplitSource | undefined): SplitSource {
  const whole = { text, blocks: [{ start: 0, source: text, type: "root", key: "root-0" }] };
  if (definition.test(text)) return whole;
  const kept = previous && text.startsWith(previous.text) ? previous.blocks.slice(0, -2) : [];
  const from = previous?.blocks[kept.length]?.start ?? 0;
  const tail = text.slice(from);
  let parsed: { start: number; type: string }[];
  try {
    parsed = blockParser.parse(tail).children.map((child, index) => ({
      start: index === 0 ? 0 : tail.lastIndexOf("\n", (child.position?.start.offset ?? 1) - 1) + 1,
      type: child.type,
    }));
  } catch {
    return whole;
  }
  if (parsed.length === 0) parsed = [{ start: 0, type: "root" }];
  const counts = new Map<string, number>();
  for (const block of kept) counts.set(block.type, (counts.get(block.type) ?? 0) + 1);
  return {
    text,
    blocks: [
      ...kept,
      ...parsed.map(({ start, type }, index) => {
        const count = counts.get(type) ?? 0;
        counts.set(type, count + 1);
        return {
          start: from + start,
          source: tail.slice(start, parsed[index + 1]?.start ?? tail.length),
          type,
          key: `${type}-${count}`,
        };
      }),
    ],
  };
}

export const ChatMarkdown = memo(function ChatMarkdown({
  children,
  streaming = false,
  renderMention,
  onOpenPage,
  onOpenFile,
  onRevealFolder,
}: ChatMarkdownProps) {
  const { request, dialog } = useExternalLinkConfirm();
  // A streamed reply stays split once it finishes, so its blocks are not drawn again.
  const [split, setSplit] = useState(streaming);
  if (streaming && !split) setSplit(true);
  const previousSplit = useRef<SplitSource | undefined>(undefined);
  const blocks = useMemo(() => {
    if (!split) return undefined;
    previousSplit.current = splitSource(children, previousSplit.current);
    return previousSplit.current.blocks;
  }, [children, split]);

  const inlineChips = useMemo(
    () => ({ renderMention, onOpenPage, onOpenFile, onRevealFolder }),
    [renderMention, onOpenPage, onOpenFile, onRevealFolder],
  );
  return (
    <ConfirmLinkContext.Provider value={request}>
      <InlineChipsContext.Provider value={inlineChips}>
        <div
          className={streaming ? "rk-chat-markdown rk-chat-markdown-streaming" : "rk-chat-markdown"}
        >
          <LinkFaviconsPausedContext.Provider value={streaming}>
            <PlainTextOnFailure text={children}>
              {blocks ? (
                blocks.map((block, index) => (
                  <Fragment key={block.key}>
                    {/* The line break react-markdown puts between blocks, so the DOM matches. */}
                    {index > 0 ? "\n" : null}
                    <MarkdownBlock
                      source={block.source}
                      streaming={streaming && index === blocks.length - 1}
                    />
                  </Fragment>
                ))
              ) : (
                <MarkdownBlock source={children} streaming={streaming} />
              )}
            </PlainTextOnFailure>
          </LinkFaviconsPausedContext.Provider>
          {streaming ? <span aria-hidden="true" className="rk-chat-markdown-cursor" /> : null}
        </div>
      </InlineChipsContext.Provider>
      {dialog}
    </ConfirmLinkContext.Provider>
  );
});

export type { ChatMarkdownProps, LinkFavicons } from "./markdown.js";
export {
  LinkFaviconsContext,
  RemoteImagesContext,
  useLinkFavicon,
  withBlockMentions,
} from "./markdown.js";
export type { MarkdownCopy } from "./markdown-copy.js";
export { defaultMarkdownCopy, MarkdownCopyProvider } from "./markdown-copy.js";
export { MarkdownLinkPromptProvider } from "./markdown-link-prompt.js";
