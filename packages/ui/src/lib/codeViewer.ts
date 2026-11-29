/* eslint-disable max-lines -- codeViewer 集中维护文件、文本、图片和 diff 预览提取；本次只收敛 tool identity，不顺手拆文件以免扩大回归面。 */
import type { BundledLanguage } from "shiki";
import { getMediaPreviewFormat, type MediaPreviewKind } from "@zcode/shared";
import type { TaskChatToolCall as ChatToolCall } from "@/lib/taskChatMessageTypes.js";
import type { CodeViewerWorkspaceScope } from "@/lib/codeViewerWorkspaceScope.js";
import type {
  QuoteHighlightNote,
  QuoteHighlightTarget,
  ReviewQuoteMarkTarget,
} from "@/lib/quoteSearch.js";
import {
  decodeFilePathUriEscapes,
  getPathLeaf,
  isAbsoluteFilePath,
  joinFilePath,
} from "@/lib/path.js";
import {
  buildUnifiedDiff,
  extractBeforeAfter,
  extractStructuredDiff,
} from "@/lib/toolDiffPreview.js";
import {
  isFileContentWriteToolCall,
  isFileDiffToolCall,
  resolveToolCallIdentity,
} from "@/lib/toolIdentity.js";

export { buildUnifiedDiff } from "@/lib/toolDiffPreview.js";

export const FILE_VIEWER_MAX_TEXT_BYTES = 256 * 1024;
export interface FileCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "file";
  title: string;
  path: string;
  /**
   * 打开原件时顺带标出这句原文（审查定位用）。
   *
   * 为什么原件也要能高亮：审查问题的真相在**原件**里（版式、上下文都是原件说了算），用户点一条问题
   * 首先想看的是「这是在原件哪一页哪一句话」。原件的渲染面（docx 预览的 DOM）不含字符偏移，
   * 所以和提取正文一样按「片段 + 第几处」重新定位（见 lib/quoteHighlightDom.ts）。
   * 只对能高亮的原件类型有意义（docx）；xlsx 是 canvas 渲染、没有文本层，PDF 需要逐页搜，暂不声明。
   */
  quoteHighlight?: QuoteHighlightTarget;
}

export interface CodeReviewAnchor {
  requestId: string;
  title: string;
  body: string;
  priority?: 0 | 1 | 2 | 3;
  startLine?: number;
  endLine?: number;
  /**
   * 字符级定位（相对**被打开文件的文本**）：审查问题多来自提取文本（docx/pdf 无行号），
   * 错别字往往在行中间，只有行号不足以指出位置。
   *
   * 展示侧目前只能做到「按偏移换算出所在行 + 行高亮」，并把 `quote` 作为评论的
   * selectedText 显示出来 —— `@pierre/diffs` 的 FileOptions 没有字符级装饰钩子
   * （见 docs/未完成/未完成-审查板块-方案-v1.md §3.3 的说明），字符级背景色需要自渲染文本层。
   */
  startOffset?: number;
  endOffset?: number;
  /** 命中的原文片段：无偏移时的兜底定位，同时让人一眼看到命中的是哪几个字 */
  quote?: string;
  /**
   * 片段在正文里是第几次出现（1 起）。渲染后的 markdown 预览里没有字符偏移的概念，只能按
   * 片段文字重新定位；同一句话在文中重复时靠这个序号才能落在工具栏说的那一处（偏移与序号
   * 都由工具在提取正文上算出，见 docs/未完成/未完成-审查板块-方案-v1.md §3.3）。
   */
  occurrence?: number;
  /** 严重度：与结构化问题条的 severity 同口径，供卡片着色 */
  severity?: "error" | "warning" | "info";
  /** 定位卡内容：原件/正文预览上贴着命中处显示的「这是什么问题 + 改成什么」 */
  note?: QuoteHighlightNote;
  /** 采纳标记载荷：定位卡右上角对号写进 marks store 的内容 */
  mark?: ReviewQuoteMarkTarget;
  /**
   * 被打开正文的形态。审查定位打开的是**提取出来的正文**（docx/xlsx/pdf 经解析工具转成
   * markdown），要按正文渲染并按片段高亮；代码评论锚点打开的是源码，必须走代码预览器。
   *
   * 缺省按 `"plain"`（源码）—— 这条缺省是安全方向的：把源码当 markdown 渲染会吃掉缩进与
   * 特殊字符，把正文当源码显示只是不好看。扩展名不能承担这个判断：`.txt` 快照是历史遗留，
   * 内容同样是提取正文（见 docs/未完成/未完成-审查板块-方案-v1.md §3.3）。
   */
  textFormat?: "markdown" | "plain";
}

export interface CodeReviewCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "code-review";
  title: string;
  path: string;
  review: CodeReviewAnchor;
}

export interface TextCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "text";
  title: string;
  path?: string;
  content: string;
  language: BundledLanguage;
}

export interface PatchCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "patch";
  title: string;
  path?: string;
  patch: string;
}

export interface MultiFileDiffCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "multi-file-diff";
  title: string;
  path?: string;
  beforeContent: string;
  afterContent: string;
}
export interface ImageCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "image";
  title: string;
  path: string;
  mediaType: string;
}

export interface MediaCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "media";
  title: string;
  path: string;
  kind: MediaPreviewKind;
  mediaType: string;
  url?: string;
}

export interface PdfCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "pdf";
  title: string;
  path: string;
  /**
   * 审查定位：PDF 预览有文本层（react-pdf 默认渲染），可在原件里按片段标出高亮。
   * PDF 一次只挂一页，所以消费方要先用 pdf.js 的文本抽取找出片段在第几页，再跳页 + 高亮。
   */
  quoteHighlight?: QuoteHighlightTarget;
}

export interface PptxCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "pptx";
  title: string;
  path: string;
  referenceNavigation?: PptxReferencePreviewNavigation;
}

export interface PptxReferencePreviewNavigation {
  requestId: string;
  pageIndex: number;
  expectedSourceFingerprint: string;
}

export type CodeViewerSource =
  | FileCodeViewerSource
  | CodeReviewCodeViewerSource
  | TextCodeViewerSource
  | PatchCodeViewerSource
  | MultiFileDiffCodeViewerSource
  | ImageCodeViewerSource
  | MediaCodeViewerSource
  | PdfCodeViewerSource
  | PptxCodeViewerSource;

const EXTENSION_TO_LANGUAGE: Record<string, BundledLanguage> = {
  bash: "bash",
  c: "c",
  cc: "cpp",
  cpp: "cpp",
  css: "css",
  diff: "diff",
  go: "go",
  h: "c",
  htm: "html",
  html: "html",
  java: "java",
  js: "javascript",
  json: "json",
  jsx: "jsx",
  md: "markdown",
  mermaid: "mermaid",
  mmd: "mermaid",
  mjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  sql: "sql",
  svg: "xml",
  text: "log",
  toml: "toml",
  ts: "typescript",
  tsx: "tsx",
  txt: "log",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
};

const IMAGE_EXTENSION_TO_MEDIA_TYPE: Record<string, string> = {
  apng: "image/apng",
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeToolLabel(label: string, fallbackPath?: string) {
  const trimmedLabel = label.trim();
  if (trimmedLabel) {
    return trimmedLabel;
  }

  if (fallbackPath) {
    return getPathLeaf(fallbackPath);
  }

  return "Tool Preview";
}

function findStringField(value: unknown, keys: readonly string[]): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate;
    }
  }

  return undefined;
}

function looksLikeDiff(text: string): boolean {
  return /^(diff --git|--- |\+\+\+ |@@ )/m.test(text);
}

function extractDiffText(value: unknown): string | undefined {
  if (typeof value === "string" && looksLikeDiff(value)) {
    return value;
  }

  return findStringField(value, ["diff", "patch", "unifiedDiff", "unified_diff"]);
}

function extractContentText(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }

  return findStringField(value, [
    "content",
    "text",
    "fileContent",
    "contents",
    "code",
    "result",
    "value",
  ]);
}

function extractRawPath(value: unknown): string | undefined {
  return findStringField(value, [
    "path",
    "filePath",
    "file_path",
    "filename",
    "targetPath",
    "target_path",
    "targetFile",
    "target_file",
    "file",
  ]);
}

function buildTextPreview(
  title: string,
  path: string | undefined,
  content: string,
): TextCodeViewerSource {
  return {
    type: "text",
    title,
    path,
    content,
    language: inferCodeLanguage(path, content),
  };
}

function resolveViewerPath(rawPath: string | undefined, workspacePath: string) {
  if (!rawPath) {
    return undefined;
  }

  const decodedPath = decodeFilePathUriEscapes(rawPath);
  if (isAbsoluteFilePath(decodedPath)) {
    return decodedPath;
  }

  return joinFilePath(workspacePath, decodedPath);
}

export function inferCodeLanguage(path?: string, contentHint?: string): BundledLanguage {
  if (path) {
    const leaf = getPathLeaf(path);
    const extension = leaf.includes(".") ? leaf.split(".").pop()?.toLowerCase() : undefined;
    if (extension && EXTENSION_TO_LANGUAGE[extension]) {
      return EXTENSION_TO_LANGUAGE[extension];
    }
  }

  if (contentHint?.startsWith("#!/")) {
    if (contentHint.includes("python")) {
      return "python";
    }

    if (contentHint.includes("bash") || contentHint.includes("sh")) {
      return "bash";
    }
  }

  if (contentHint && looksLikeDiff(contentHint)) {
    return "diff";
  }

  return "log";
}

export function inferImageMediaType(path?: string): string | null {
  if (!path) {
    return null;
  }

  const leaf = getPathLeaf(path);
  const extension = leaf.includes(".") ? leaf.split(".").pop()?.toLowerCase() : undefined;
  if (!extension) {
    return null;
  }

  return IMAGE_EXTENSION_TO_MEDIA_TYPE[extension] ?? null;
}

export function inferMediaPreview(
  path?: string,
): Omit<MediaCodeViewerSource, "type" | "title" | "path"> | null {
  if (!path) return null;
  const format = getMediaPreviewFormat(path);
  return format ? { kind: format.kind, mediaType: format.mediaType } : null;
}

export function isImagePreviewPath(path?: string): boolean {
  return inferImageMediaType(path) !== null;
}

export function isPdfPreviewPath(path?: string): boolean {
  if (!path) {
    return false;
  }
  return getPathLeaf(path).toLowerCase().endsWith(".pdf");
}

export function isPptxPreviewPath(path?: string): boolean {
  if (!path) {
    return false;
  }
  return getPathLeaf(path).toLowerCase().endsWith(".pptx");
}

function isUsableDiffFileTarget(target: string | null | undefined): target is string {
  const trimmedTarget = target?.trim();
  return Boolean(trimmedTarget && trimmedTarget !== "/dev/null");
}

function unquoteDiffPath(path: string): string {
  const trimmedPath = path.trim();
  if (trimmedPath.length >= 2 && trimmedPath.startsWith('"') && trimmedPath.endsWith('"')) {
    return trimmedPath.slice(1, -1);
  }

  return trimmedPath;
}

function stripDiffPathPrefix(path: string): string {
  const unquotedPath = unquoteDiffPath(path);
  if (unquotedPath.startsWith("a/") || unquotedPath.startsWith("b/")) {
    return unquotedPath.slice(2);
  }

  return unquotedPath;
}

function parseDiffHeaderPath(headerValue: string): string | null {
  const trimmedValue = headerValue.trim();
  if (!trimmedValue) {
    return null;
  }

  if (trimmedValue.startsWith('"')) {
    const quotedPathMatch = trimmedValue.match(/^"((?:\\.|[^"\\])+)"/);
    return quotedPathMatch?.[1] ? stripDiffPathPrefix(quotedPathMatch[1]) : null;
  }

  const pathWithoutTimestamp = trimmedValue.split("\t", 1)[0]?.trim();
  return pathWithoutTimestamp ? stripDiffPathPrefix(pathWithoutTimestamp) : null;
}

function parseDiffGitLinePath(line: string): string | null {
  const gitPathMatch = line.match(
    /^diff --git (?:"((?:\\.|[^"\\])*)"|(\S+)) (?:"((?:\\.|[^"\\])*)"|(\S+))$/,
  );
  const nextPath = gitPathMatch?.[3] ?? gitPathMatch?.[4];
  const previousPath = gitPathMatch?.[1] ?? gitPathMatch?.[2];
  const normalizedNextPath = nextPath ? stripDiffPathPrefix(nextPath) : null;
  if (isUsableDiffFileTarget(normalizedNextPath)) {
    return normalizedNextPath;
  }

  const normalizedPreviousPath = previousPath ? stripDiffPathPrefix(previousPath) : null;
  return isUsableDiffFileTarget(normalizedPreviousPath) ? normalizedPreviousPath : null;
}

function getPatchHeaderFileTarget(patch: string): string | null {
  for (const line of patch.split(/\r?\n/)) {
    const diffGitTarget = parseDiffGitLinePath(line);
    if (diffGitTarget) {
      return diffGitTarget;
    }

    if (line.startsWith("+++ ")) {
      const nextFileTarget = parseDiffHeaderPath(line.slice(4));
      if (isUsableDiffFileTarget(nextFileTarget)) {
        return nextFileTarget;
      }
    }
  }

  for (const line of patch.split(/\r?\n/)) {
    if (!line.startsWith("--- ")) {
      continue;
    }

    const previousFileTarget = parseDiffHeaderPath(line.slice(4));
    if (isUsableDiffFileTarget(previousFileTarget)) {
      return previousFileTarget;
    }
  }

  return null;
}

export function getDiffSourceFileTarget(
  source: PatchCodeViewerSource | MultiFileDiffCodeViewerSource,
): string | null {
  if (isUsableDiffFileTarget(source.path)) {
    return source.path;
  }

  if (source.type === "patch") {
    return getPatchHeaderFileTarget(source.patch);
  }

  return null;
}

export function createDiffSourceFilePreviewSource(
  source: PatchCodeViewerSource | MultiFileDiffCodeViewerSource,
  fallbackWorkspacePath?: string,
): FileCodeViewerSource | null {
  const fileTarget = getDiffSourceFileTarget(source);
  if (!fileTarget) {
    return null;
  }

  const workspacePath = source.workspacePath ?? fallbackWorkspacePath;
  if (!isAbsoluteFilePath(fileTarget) && !workspacePath) {
    return null;
  }

  const path = resolveViewerPath(fileTarget, workspacePath ?? "");
  if (!path) {
    return null;
  }

  // diff tab 只保存 diff source；打开“原文件预览”时必须保留 workspace scope，
  // 否则远程 workspace 或手机远控会按本地路径边界去读文件。
  return {
    type: "file",
    title: getPathLeaf(path),
    path,
    ...(workspacePath ? { workspacePath } : {}),
    ...(source.workspaceIdentity ? { workspaceIdentity: source.workspaceIdentity } : {}),
    ...(source.workspaceRemoteSessionId
      ? { workspaceRemoteSessionId: source.workspaceRemoteSessionId }
      : {}),
  };
}

export function getToolCallCodePreview(
  toolCall: ChatToolCall,
  workspacePath: string,
): CodeViewerSource | null {
  // 结构化 diff 是工具结果的显式变更事实，优先于 input/output 中的全文预览。
  const structuredDiff = extractStructuredDiff(toolCall.raw);
  const resolvedPath = resolveViewerPath(
    structuredDiff?.path ?? extractRawPath(toolCall.input) ?? extractRawPath(toolCall.output),
    workspacePath,
  );
  const viewerTitle = normalizeToolLabel(toolCall.title ?? toolCall.kind, resolvedPath);
  const identity = resolveToolCallIdentity(toolCall);
  const isDiffTool = isFileDiffToolCall(toolCall, identity);
  const isReadTool = identity.family === "file-read";
  const isWriteTool = isFileContentWriteToolCall(toolCall, identity);

  if (structuredDiff) {
    const patch = buildUnifiedDiff(
      structuredDiff.oldText,
      structuredDiff.newText,
      resolvedPath ? getPathLeaf(resolvedPath) : "preview",
    );

    if (patch) {
      return {
        type: "patch",
        title: viewerTitle,
        path: resolvedPath,
        patch,
      };
    }

    return {
      ...buildTextPreview(viewerTitle, resolvedPath, structuredDiff.newText),
    };
  }

  const explicitPatch = extractDiffText(toolCall.output) ?? extractDiffText(toolCall.input);
  if (explicitPatch) {
    return {
      type: "patch",
      title: viewerTitle,
      path: resolvedPath,
      patch: explicitPatch,
    };
  }

  if (isDiffTool) {
    const beforeAfter = extractBeforeAfter(toolCall.input) ?? extractBeforeAfter(toolCall.output);
    if (beforeAfter) {
      const patch = buildUnifiedDiff(
        beforeAfter.before,
        beforeAfter.after,
        resolvedPath ? getPathLeaf(resolvedPath) : "preview",
      );

      if (patch) {
        return {
          type: "patch",
          title: viewerTitle,
          path: resolvedPath,
          patch,
        };
      }

      return {
        ...buildTextPreview(viewerTitle, resolvedPath, beforeAfter.after),
      };
    }
  }

  const preferredContent = isReadTool
    ? (extractContentText(toolCall.output) ?? extractContentText(toolCall.input))
    : isWriteTool
      ? (extractContentText(toolCall.input) ?? extractContentText(toolCall.output))
      : (extractContentText(toolCall.output) ?? extractContentText(toolCall.input));

  if (preferredContent) {
    return buildTextPreview(viewerTitle, resolvedPath, preferredContent);
  }

  if (
    resolvedPath &&
    (isDiffTool || isReadTool || isWriteTool) &&
    isImagePreviewPath(resolvedPath)
  ) {
    return {
      type: "image",
      title: viewerTitle,
      path: resolvedPath,
      mediaType: inferImageMediaType(resolvedPath) ?? "application/octet-stream",
    };
  }

  if (resolvedPath) {
    return {
      type: "file",
      title: viewerTitle,
      path: resolvedPath,
    };
  }

  return null;
}

export function getToolCallCodeContentPreview(
  toolCall: ChatToolCall,
  workspacePath: string,
): TextCodeViewerSource | null {
  const structuredDiff = extractStructuredDiff(toolCall.raw);
  const resolvedPath = resolveViewerPath(
    structuredDiff?.path ?? extractRawPath(toolCall.input) ?? extractRawPath(toolCall.output),
    workspacePath,
  );
  const viewerTitle = normalizeToolLabel(toolCall.title ?? toolCall.kind, resolvedPath);
  const identity = resolveToolCallIdentity(toolCall);
  const isDiffTool = isFileDiffToolCall(toolCall, identity);
  const isReadTool = identity.family === "file-read";
  const isWriteTool = isFileContentWriteToolCall(toolCall, identity);

  if (structuredDiff) {
    return buildTextPreview(viewerTitle, resolvedPath, structuredDiff.newText);
  }

  if (isDiffTool) {
    const beforeAfter = extractBeforeAfter(toolCall.input) ?? extractBeforeAfter(toolCall.output);
    if (beforeAfter) {
      return buildTextPreview(viewerTitle, resolvedPath, beforeAfter.after);
    }
  }

  const preferredContent = isReadTool
    ? (extractContentText(toolCall.output) ?? extractContentText(toolCall.input))
    : isWriteTool
      ? (extractContentText(toolCall.input) ?? extractContentText(toolCall.output))
      : (extractContentText(toolCall.output) ?? extractContentText(toolCall.input));

  if (!preferredContent) {
    return null;
  }

  return buildTextPreview(viewerTitle, resolvedPath, preferredContent);
}
