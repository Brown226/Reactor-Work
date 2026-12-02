import type {
  ConversationSnapshot,
  ConversationTopicFrame,
} from "@zcode/shared/zcode-protocol-v4";
import { SessionDataLayer } from "@/v4/sessionDataLayer.js";
import type { ConversationTransport } from "@/v4/transport.js";

function makeSnapshot(sessionId: string, revision: number, rowCount: number): ConversationSnapshot {
  const rows = Array.from({ length: rowCount }, (_, index) => ({
    kind: "assistantText" as const,
    rowId: index + 1,
    turnId: `${sessionId}-turn`,
    createdAt: 1_700_000_000_000 + index,
    createdAtSeq: index + 1,
    entityId: `${sessionId}-text-${index}`,
    state: "complete" as const,
    text: `${sessionId}-r${revision}-row-${index}`,
  }));
  return {
    protocolVersion: 1,
    sessionId,
    logEpoch: `${sessionId}-epoch`,
    seq: revision,
    revision,
    control: {
      phase: "completedSuccess",
      sessionEnded: true,
      canStop: false,
      stopState: "idle",
      stopTargetKind: "unknown",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    },
    availability: {},
    inputRouting: {},
    meta: { title: sessionId, titleSource: "default" },
    config: {
      provider: "",
      model: "",
      thought: "",
      thoughtLevels: [],
      followupMode: "queue",
      mode: "build",
    },
    modelTransition: null,
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    queue: { items: [], autoDrain: true },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    subagents: { revision: 0, childSessionIds: [], running: [], endedTotal: 0 },
    goal: null,
    plan: null,
    workspaceHookAdmission: null,
    rows: {
      window: rows,
      totalCount: rows.length,
      firstRowId: rows[0]?.rowId ?? null,
    },
  } as ConversationSnapshot;
}

class FakeTransport implements ConversationTransport {
  private readonly listeners = new Set<
    (frame: ConversationTopicFrame, context?: { deliveryKind: "initial" | "online" | "recovery" }) => void
  >();
  private snapshot: ConversationSnapshot;
  private delayMs = 0;
  private subscriptionSeq = 0;

  constructor(snapshot: ConversationSnapshot) {
    this.snapshot = snapshot;
  }

  setSnapshot(snapshot: ConversationSnapshot, delayMs = 0) {
    this.snapshot = snapshot;
    this.delayMs = delayMs;
  }

  onFrame(
    listener: (
      frame: ConversationTopicFrame,
      context?: { deliveryKind: "initial" | "online" | "recovery" },
    ) => void,
  ) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onAssemblyFault() {
    return () => {};
  }

  onRuntimeRestart() {
    return () => {};
  }

  async subscribe(params: { topic: string }) {
    const snapshot = this.snapshot;
    const subscriptionId = `sub-${++this.subscriptionSeq}`;
    const emit = () => {
      const frame: ConversationTopicFrame = {
        topic: params.topic,
        subscriptionId,
        logEpoch: snapshot.logEpoch,
        fromSeq: 0,
        toSeq: snapshot.seq,
        payload: { kind: "snapshot", snapshot },
      } as ConversationTopicFrame;
      for (const listener of this.listeners) listener(frame, { deliveryKind: "initial" });
    };
    if (this.delayMs > 0) setTimeout(emit, this.delayMs);
    else queueMicrotask(emit);
    return {
      ack: { subscriptionId, mode: "snapshot" as const, logEpoch: snapshot.logEpoch },
    };
  }

  activate() {}

  async unsubscribe() {}

  async queryCommands() {
    return { results: [] };
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForLive(lease: ReturnType<SessionDataLayer["acquire"]>) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const state = lease.store.getState();
    if (state.status === "live" && state.projectionReady) return state.snapshot;
    if (state.status === "error") throw new Error(state.lastError ?? "fixture subscribe failed");
    await sleep(2);
  }
  throw new Error("fixture store did not become live");
}

async function primeCache(sessionId: string, rowCount: number) {
  const transport = new FakeTransport(makeSnapshot(sessionId, 1, rowCount));
  const layer = new SessionDataLayer({ transport, keepWarmMs: 5 });
  const lease = layer.acquire(sessionId);
  await waitForLive(lease);
  lease.release();
  await sleep(20);
  return { layer, transport };
}

async function run() {
  const evidence: Record<string, unknown> = {};

  const replay = await primeCache("replay", 60);
  const cached = replay.layer.getCachedSnapshot("replay");
  evidence.cachePrimed = cached?.rows.window.length === 60;
  replay.transport.setSnapshot(makeSnapshot("replay", 2, 60), 40);
  const reopened = replay.layer.acquire("replay");
  const immediate = reopened.store.getState();
  evidence.immediateStatus = immediate.status;
  evidence.immediateRows = immediate.snapshot?.rows.window.length ?? 0;
  evidence.immediateRevision = immediate.snapshot?.revision ?? null;
  await sleep(70);
  const refreshed = await waitForLive(reopened);
  evidence.refreshedRevision = refreshed?.revision ?? null;
  reopened.release();
  replay.layer.dispose();

  const lruTransport = new FakeTransport(makeSnapshot("lru-0", 1, 1));
  const lru = new SessionDataLayer({ transport: lruTransport, keepWarmMs: 5 });
  for (let index = 0; index < 5; index += 1) {
    const sessionId = `lru-${index}`;
    lruTransport.setSnapshot(makeSnapshot(sessionId, 1, 1));
    const lease = lru.acquire(sessionId);
    await waitForLive(lease);
    lease.release();
    await sleep(12);
  }
  evidence.lru = {
    oldest: lru.getCachedSnapshot("lru-0") !== null,
    retained: [1, 2, 3, 4].map((index) => lru.getCachedSnapshot(`lru-${index}`) !== null),
  };
  lru.dispose();

  const expanded = await primeCache("expanded", 61);
  evidence.expandedCached = expanded.layer.getCachedSnapshot("expanded") !== null;
  expanded.layer.dispose();

  const forgotten = await primeCache("forgotten", 1);
  evidence.forgottenBefore = forgotten.layer.getCachedSnapshot("forgotten") !== null;
  forgotten.layer.forget("forgotten");
  evidence.forgottenAfter = forgotten.layer.getCachedSnapshot("forgotten") !== null;
  forgotten.layer.dispose();

  const disposed = await primeCache("disposed", 1);
  evidence.disposedBefore = disposed.layer.getCachedSnapshot("disposed") !== null;
  disposed.layer.dispose();
  evidence.disposedAfter = disposed.layer.getCachedSnapshot("disposed") !== null;

  return evidence;
}

Object.assign(window, { __historyConversationOpenFixture: { run } });
document.body.textContent = "ready";
