import {
  SESSION_ENTRY_DECISION_LEDGER,
  type DecisionLedgerEntry,
  type DecisionLedgerEntryInput,
  type DecisionLedgerKind,
  type SessionId,
  type SessionStorePort,
} from "@zcode/contracts";

export const DECISION_LEDGER_MAX_ENTRIES = 40;
export const DECISION_LEDGER_MAX_PROMPT_CHARS = 3_600;

export interface DecisionLedgerState {
  version: 1;
  entries: DecisionLedgerEntry[];
}

export function parseDecisionLedgerState(data: unknown): DecisionLedgerState | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const record = data as { version?: unknown; entries?: unknown };
  if (record.version !== 1 || !Array.isArray(record.entries)) return undefined;
  const entries: DecisionLedgerEntry[] = [];
  for (const raw of record.entries) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    if (
      typeof entry.id !== "string" ||
      !isDecisionLedgerKind(entry.kind) ||
      typeof entry.text !== "string" ||
      typeof entry.createdAt !== "number"
    ) {
      continue;
    }
    entries.push({
      id: entry.id,
      kind: entry.kind,
      text: entry.text,
      createdAt: entry.createdAt,
      ...(typeof entry.reason === "string" && entry.reason ? { reason: entry.reason } : {}),
    });
  }
  return { version: 1, entries: entries.slice(-DECISION_LEDGER_MAX_ENTRIES) };
}

export function mergeDecisionLedger(
  current: DecisionLedgerState | undefined,
  additions: readonly DecisionLedgerEntryInput[],
  options: { replace?: boolean; now?: number; idFactory?: () => string } = {},
): { state: DecisionLedgerState; added: number } {
  const now = options.now ?? Date.now();
  const existing = options.replace ? [] : [...(current?.entries ?? [])];
  const seen = new Set(existing.map((entry) => dedupeKey(entry.kind, entry.text)));
  let added = 0;
  for (const addition of additions) {
    const text = compactText(addition.text, 300);
    if (!text) continue;
    const key = dedupeKey(addition.kind, text);
    if (seen.has(key)) continue;
    seen.add(key);
    existing.push({
      id: options.idFactory?.() ?? `ledger_${now}_${existing.length + 1}`,
      kind: addition.kind,
      text,
      ...(addition.reason?.trim() ? { reason: compactText(addition.reason, 300) } : {}),
      createdAt: now,
    });
    added += 1;
  }
  return { state: { version: 1, entries: trimLedgerEntries(existing) }, added };
}

export function formatDecisionLedgerPrompt(
  state: DecisionLedgerState | undefined,
  maxChars = DECISION_LEDGER_MAX_PROMPT_CHARS,
): string {
  if (!state || state.entries.length === 0) return "";
  const header =
    "Decision ledger for this session (constraints are binding; decisions are settled; dead ends must not be retried; commands are known-working):";
  const lines = [header];
  let used = header.length;
  const ordered = [
    ...state.entries.filter((entry) => entry.kind === "constraint"),
    ...state.entries.filter((entry) => entry.kind === "decision"),
    ...state.entries.filter((entry) => entry.kind === "dead_end"),
    ...state.entries.filter((entry) => entry.kind === "command"),
  ];
  let omitted = 0;
  for (const entry of ordered) {
    const line = `- [${entry.kind}] ${entry.text}${entry.reason ? ` — ${entry.reason}` : ""}`;
    if (used + line.length + 1 > maxChars) {
      omitted += 1;
      continue;
    }
    lines.push(line);
    used += line.length + 1;
  }
  if (omitted > 0) lines.push(`- [${omitted} earlier ledger entries omitted]`);
  return lines.join("\n");
}

export async function readDecisionLedger(
  sessionStore: Pick<SessionStorePort, "sessionEntries"> | undefined,
  sessionId: SessionId,
): Promise<DecisionLedgerState | undefined> {
  if (!sessionStore?.sessionEntries) return undefined;
  const entries = await sessionStore.sessionEntries({
    sessionID: sessionId,
    type: SESSION_ENTRY_DECISION_LEDGER,
  });
  return parseDecisionLedgerState(entries.at(-1)?.data);
}

export async function saveDecisionLedger(
  sessionStore: Pick<SessionStorePort, "saveSessionEntry"> | undefined,
  sessionId: SessionId,
  state: DecisionLedgerState,
): Promise<boolean> {
  if (!sessionStore?.saveSessionEntry) return false;
  const timestamp = Date.now();
  await sessionStore.saveSessionEntry({
    id: `${sessionId}:runtime-decision-ledger`,
    sessionID: sessionId,
    type: SESSION_ENTRY_DECISION_LEDGER,
    touchSession: false,
    time: { created: timestamp, updated: timestamp },
    data: state,
  });
  return true;
}

/** Coordinator → worker handoff: prepend the parent ledger and ask for new findings. */
export async function withCoordinatorLedgerPrompt(
  sessionStore: Pick<SessionStorePort, "sessionEntries"> | undefined,
  sessionId: SessionId,
  prompt: string,
): Promise<string> {
  const ledger = formatDecisionLedgerPrompt(await readDecisionLedger(sessionStore, sessionId));
  if (!ledger) return prompt;
  return [
    "<coordinator_ledger>",
    ledger,
    "</coordinator_ledger>",
    "",
    prompt,
    "",
    "Respect the coordinator ledger above. If you discover a new constraint, settled decision, or dead end, report it concisely to the coordinator.",
  ].join("\n");
}

export function hashDecisionLedgerPrompt(prompt: string): string {
  let hash = 2166136261;
  for (let index = 0; index < prompt.length; index++) {
    hash ^= prompt.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `ledger_${(hash >>> 0).toString(16)}_${prompt.length}`;
}

function trimLedgerEntries(entries: DecisionLedgerEntry[]): DecisionLedgerEntry[] {
  if (entries.length <= DECISION_LEDGER_MAX_ENTRIES) return entries;
  const excess = entries.length - DECISION_LEDGER_MAX_ENTRIES;
  // Evict oldest non-constraint entries before touching binding constraints.
  const evictable = entries.filter((entry) => entry.kind !== "constraint").slice(0, excess);
  const evictIds = new Set(evictable.map((entry) => entry.id));
  const remaining = entries.filter((entry) => !evictIds.has(entry.id));
  return remaining.slice(-DECISION_LEDGER_MAX_ENTRIES);
}

function dedupeKey(kind: DecisionLedgerKind, text: string): string {
  return `${kind}:${text.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

function compactText(value: string, max: number): string {
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

function isDecisionLedgerKind(value: unknown): value is DecisionLedgerKind {
  return value === "constraint" || value === "decision" || value === "dead_end" || value === "command";
}
