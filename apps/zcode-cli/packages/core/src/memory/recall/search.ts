import type { FileSystemPort } from "@zcode/contracts";
import { scanMemoryManifest } from "./manifest.js";
import type { MemoryManifestEntry, MemoryRecallType } from "./types.js";

export interface MemorySearchMatch {
  filename: string;
  filePath: string;
  type?: MemoryRecallType;
  description?: string;
  mtimeMs: number;
  score: number;
  snippet: string;
}

export interface MemorySearchResult {
  matches: MemorySearchMatch[];
  totalCandidates: number;
  truncated: boolean;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "do",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
]);

export async function searchProjectMemories(input: {
  fileSystem: FileSystemPort;
  rootDir: string;
  query: string;
  maxResults?: number;
  type?: MemoryRecallType;
  signal?: AbortSignal;
}): Promise<MemorySearchResult> {
  const maxResults = Math.max(1, Math.min(10, input.maxResults ?? 5));
  const manifest = await scanMemoryManifest({
    fileSystem: input.fileSystem,
    rootDir: input.rootDir,
    signal: input.signal,
  });
  const candidates = manifest.filter((entry) => !input.type || entry.type === input.type);
  const queryTerms = tokenize(input.query);
  if (candidates.length === 0) return { matches: [], totalCandidates: 0, truncated: false };

  const settled = await Promise.allSettled(
    candidates.map(async (entry) => {
      let content = "";
      try {
        const read = await input.fileSystem.readTextFile(
          { path: entry.filePath, maxBytes: 256 * 1024 },
          { signal: input.signal },
        );
        content = read.content;
      } catch {
        // Fall back to manifest metadata when a single file is unreadable.
      }
      return { entry, body: stripFrontmatter(content), content };
    }),
  );
  const docs = settled
    .filter(
      (result): result is PromiseFulfilledResult<{ entry: MemoryManifestEntry; body: string; content: string }> =>
        result.status === "fulfilled",
    )
    .map((result) => result.value);

  const terms = queryTerms.length > 0 ? queryTerms : ["memory"];
  const docFrequency = new Map<string, number>();
  const docTermCounts = docs.map(({ entry, body }) => {
    const haystack = `${entry.filename}\n${entry.description ?? ""}\n${body}`.toLowerCase();
    const counts = new Map<string, number>();
    for (const term of terms) {
      const count = countOccurrences(haystack, term);
      if (count > 0) {
        counts.set(term, count);
        docFrequency.set(term, (docFrequency.get(term) ?? 0) + 1);
      }
    }
    return counts;
  });
  const lengths = docs.map(({ entry, body }) => Math.max(1, body.length + entry.filename.length));
  const averageLength = lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, lengths.length);
  const totalDocs = Math.max(1, docs.length);

  const scored: MemorySearchMatch[] = [];
  docs.forEach(({ entry, body }, index) => {
    const counts = docTermCounts[index]!;
    if (counts.size === 0) return;
    const length = lengths[index]!;
    let score = 0;
    const lowerFilename = entry.filename.toLowerCase();
    const lowerDescription = (entry.description ?? "").toLowerCase();
    for (const term of terms) {
      const tf = counts.get(term) ?? 0;
      if (tf === 0) continue;
      const df = docFrequency.get(term) ?? 1;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      const bm25 = (tf * 2.2) / (tf + 1.2 * (1 - 0.75 + 0.75 * (length / averageLength)));
      score += idf * bm25;
      if (lowerFilename.includes(term)) score += idf * 2.5;
      if (lowerDescription.includes(term)) score += idf * 1.2;
    }
    scored.push({
      filename: entry.filename,
      filePath: entry.filePath,
      ...(entry.type ? { type: entry.type } : {}),
      ...(entry.description ? { description: entry.description } : {}),
      mtimeMs: entry.mtimeMs,
      score: Math.round(score * 1000) / 1000,
      snippet: buildSnippet(body, terms),
    });
  });

  scored.sort((left, right) => right.score - left.score || right.mtimeMs - left.mtimeMs);
  const matches = scored.slice(0, maxResults);
  return {
    matches,
    totalCandidates: scored.length,
    truncated: scored.length > matches.length,
  };
}

function tokenize(query: string): string[] {
  const lower = query.toLowerCase();
  const terms = new Set<string>();
  for (const raw of lower.split(/[^\p{L}\p{N}_]+/u)) {
    if (raw.length < 2 || STOP_WORDS.has(raw)) continue;
    terms.add(raw);
    if (/[\u3400-\u9fff]/u.test(raw)) {
      for (let index = 0; index < raw.length - 1; index++) {
        const bigram = raw.slice(index, index + 2);
        if (bigram.length === 2) terms.add(bigram);
      }
    }
  }
  return [...terms].slice(0, 24);
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while (index <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, index);
    if (found < 0) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

function buildSnippet(body: string, terms: readonly string[]): string {
  const normalized = body.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const lower = normalized.toLowerCase();
  let first = -1;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index >= 0 && (first < 0 || index < first)) first = index;
  }
  const radius = 130;
  const start = first < 0 ? 0 : Math.max(0, first - radius);
  const end = Math.min(normalized.length, (first < 0 ? 0 : first) + radius * 2);
  const slice = normalized.slice(start, end);
  return `${start > 0 ? "…" : ""}${slice}${end < normalized.length ? "…" : ""}`;
}

function stripFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) return normalized;
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return normalized;
  const after = normalized.indexOf("\n", end + 4);
  return after < 0 ? "" : normalized.slice(after + 1);
}
