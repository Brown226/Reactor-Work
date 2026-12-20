import { isOfficialCuaImageRefText } from "@zcode/zcode-cua/frame-contract";
import type { McpContentBlock, McpToolCallResult } from "@zcode/contracts";

export const OBSERVATION_TEXT_MAX_CHARS = 12_000;
export const OBSERVATION_TEXT_MAX_LINES = 420;
const SNAPSHOT_MAX_ELEMENTS = 160;
const SNAPSHOT_MAX_DOM_NODES = 220;
const SNAPSHOT_MAX_TEXT_CHARS = 240;
const SNAPSHOT_MAX_NAME_CHARS = 180;

export function isObservationCompressionEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.ZCODE_OBSERVATION_COMPRESSION?.trim().toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "off";
}

export interface ObservationTextCompressionOptions {
  maxChars?: number;
  maxLines?: number;
}

/**
 * Deterministic line-level compression for accessibility trees and UI observations.
 * Removes separator noise and collapses exact duplicate runs with a count, then keeps
 * interactive/actionable lines inside the character budget with an explicit truncation footer.
 */
export function compressObservationText(
  input: string,
  options: ObservationTextCompressionOptions = {},
): string {
  const maxChars = options.maxChars ?? OBSERVATION_TEXT_MAX_CHARS;
  const maxLines = options.maxLines ?? OBSERVATION_TEXT_MAX_LINES;
  const normalized = input
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200B-\u200D\uFEFF]/g, "");
  const rawLines = normalized.split("\n").map((line) => line.replace(/[ \t]+$/g, ""));

  const collapsed: string[] = [];
  const counts: number[] = [];
  let blankPending = false;
  for (const line of rawLines) {
    if (line.trim().length === 0) {
      if (collapsed.length > 0) blankPending = true;
      continue;
    }
    if (isSeparatorNoise(line)) continue;
    const previous = collapsed.at(-1);
    if (previous === line) {
      counts[counts.length - 1] = (counts[counts.length - 1] ?? 1) + 1;
      continue;
    }
    if (blankPending && collapsed.length > 0) {
      collapsed.push("");
      counts.push(1);
    }
    blankPending = false;
    collapsed.push(line);
    counts.push(1);
  }
  while (collapsed.at(-1) === "") {
    collapsed.pop();
    counts.pop();
  }
  for (let index = 0; index < collapsed.length; index++) {
    const count = counts[index] ?? 1;
    if (count > 1) collapsed[index] = `${collapsed[index]} ×${count}`;
  }

  const joined = collapsed.join("\n");
  if (joined.length <= maxChars && collapsed.length <= maxLines) return joined;

  const kept: string[] = [];
  let used = 0;
  let dropped = 0;
  const headLimit = Math.min(48, Math.floor(maxLines / 3));
  collapsed.forEach((line, index) => {
    if (line.length === 0) return;
    const priority = index < headLimit || isActionableObservationLine(line);
    if (!priority) {
      dropped += 1;
      return;
    }
    const extra = line.length + 1;
    if (used + extra > maxChars || kept.length >= maxLines) {
      dropped += 1;
      return;
    }
    kept.push(line);
    used += extra;
  });
  kept.push(
    `[observation compacted: kept ${kept.length}/${collapsed.length} lines, omitted ${dropped} lines]`,
  );
  return kept.join("\n");
}

export function compressCuaObservationResult(
  result: McpToolCallResult,
  options: { enabled?: boolean; maxChars?: number } = {},
): McpToolCallResult {
  if (options.enabled === false) return result;
  let changed = false;
  const content: McpContentBlock[] = result.content.map((block) => {
    if (block.type !== "text" || typeof block.text !== "string") return block;
    if (isOfficialCuaImageRefText(block.text)) return block;
    const compressed = compressObservationText(block.text, {
      ...(options.maxChars === undefined ? {} : { maxChars: options.maxChars }),
    });
    if (compressed === block.text) return block;
    changed = true;
    return { ...block, text: compressed };
  });
  return changed ? { ...result, content } : result;
}

/**
 * Compacts a JSON-serialized BrowserSnapshot-like result (url/title/elements/dom)
 * while keeping refs, roles, names, values, viewport flags and click rects usable.
 */
export function compactBrowserSnapshotJson(
  json: string,
  options: { enabled?: boolean } = {},
): string {
  if (options.enabled === false) return json;
  const trimmed = json.trim();
  if (!trimmed.startsWith("{") || !trimmed.includes('"elements"')) return json;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return json;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.elements) || typeof parsed.url !== "string") {
    return json;
  }
  const compact: Record<string, unknown> = {
    url: truncate(parsed.url, 500),
    title: typeof parsed.title === "string" ? truncate(parsed.title, 300) : "",
    truncated: parsed.truncated === true,
    elements: parsed.elements
      .filter(isRecord)
      .slice(0, SNAPSHOT_MAX_ELEMENTS)
      .map(compactSnapshotElement),
  };
  if (parsed.elements.length > SNAPSHOT_MAX_ELEMENTS) {
    compact.elementsTruncated = true;
    compact.omittedElements = parsed.elements.length - SNAPSHOT_MAX_ELEMENTS;
  }
  if (Array.isArray(parsed.dom)) {
    compact.dom = parsed.dom
      .filter(isRecord)
      .slice(0, SNAPSHOT_MAX_DOM_NODES)
      .map(compactDomNode);
    if (parsed.dom.length > SNAPSHOT_MAX_DOM_NODES) compact.domTruncated = true;
  } else if (parsed.dom !== undefined) {
    compact.domTruncated = parsed.domTruncated === true;
  }
  if (parsed.domTruncated === true) compact.domTruncated = true;
  const serialized = JSON.stringify(compact);
  return serialized.length < json.length ? serialized : json;
}

function compactSnapshotElement(element: Record<string, unknown>): Record<string, unknown> {
  const compact: Record<string, unknown> = {
    ref: typeof element.ref === "string" ? element.ref : "",
    tag: truncate(typeof element.tag === "string" ? element.tag : "", 40),
  };
  if (typeof element.role === "string" && element.role) compact.role = truncate(element.role, 60);
  if (typeof element.name === "string" && element.name) {
    compact.name = truncate(element.name, SNAPSHOT_MAX_NAME_CHARS);
  }
  if (typeof element.text === "string" && element.text) {
    compact.text = truncate(element.text, SNAPSHOT_MAX_TEXT_CHARS);
  }
  if (typeof element.value === "string" && element.value) {
    compact.value = truncate(element.value, SNAPSHOT_MAX_NAME_CHARS);
  }
  if (element.disabled === true) compact.disabled = true;
  if (element.checked === true) compact.checked = true;
  if (element.inViewport === false) compact.inViewport = false;
  if (isRecord(element.rect)) {
    compact.rect = {
      x: numberOrZero(element.rect.x),
      y: numberOrZero(element.rect.y),
      width: numberOrZero(element.rect.width),
      height: numberOrZero(element.rect.height),
    };
  }
  if (typeof element.parentRef === "string" && element.parentRef) {
    compact.parentRef = element.parentRef;
  }
  if (typeof element.framePath === "string" && element.framePath) {
    compact.framePath = truncate(element.framePath, 200);
  }
  if (!compact.name && !compact.role && typeof element.selector === "string") {
    compact.selector = truncate(element.selector, 200);
  }
  const attributes = compactSnapshotAttributes(element.attributes);
  if (attributes) compact.attributes = attributes;
  return compact;
}

function compactDomNode(node: Record<string, unknown>): Record<string, unknown> {
  const compact: Record<string, unknown> = {
    tag: truncate(typeof node.tag === "string" ? node.tag : "", 40),
    depth: numberOrZero(node.depth),
  };
  if (typeof node.ref === "string" && node.ref) compact.ref = node.ref;
  if (typeof node.role === "string" && node.role) compact.role = truncate(node.role, 60);
  if (typeof node.name === "string" && node.name) {
    compact.name = truncate(node.name, SNAPSHOT_MAX_NAME_CHARS);
  }
  if (typeof node.text === "string" && node.text) {
    compact.text = truncate(node.text, SNAPSHOT_MAX_TEXT_CHARS);
  }
  if (node.inViewport === false) compact.inViewport = false;
  return compact;
}

function compactSnapshotAttributes(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const keep = [
    "type",
    "placeholder",
    "aria-label",
    "href",
    "alt",
    "title",
    "name",
    "role",
    "data-testid",
    "for",
  ];
  const result: Record<string, string> = {};
  for (const key of keep) {
    const raw = value[key];
    if (typeof raw === "string" && raw.length > 0) result[key] = truncate(raw, 200);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function isActionableObservationLine(line: string): boolean {
  return /button|link|textbox|text field|edit|combo|menu|tab|checkbox|radio|switch|slider|scroll|image|img|\[(?:ref|id)[=:]|@e\d|role=|name=|value=|checked|selected|focused|disabled|https?:\/\//i.test(
    line,
  );
}

function isSeparatorNoise(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 4) return false;
  return /^([-_=*~#·•.])\1{3,}$/.test(trimmed);
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
