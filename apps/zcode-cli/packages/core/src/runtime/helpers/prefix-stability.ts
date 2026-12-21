import { createHash } from "node:crypto";
import type { ModelInputMessage, ModelToolContract } from "@zcode/contracts";

export type PrefixStabilityClassification =
  | "initial"
  | "identical"
  | "append_only"
  | "prefix_changed_system"
  | "prefix_changed_tools"
  | "messages_changed";

/** Provider-visible prefix snapshot; contains only hashes, token estimates and counts. */
export interface PrefixSnapshot {
  systemHash: string;
  toolsHash: string;
  hash: string;
  messageHashes: string[];
  systemTokens: number;
  toolSchemaTokens: number;
  messageTokens: number[];
  totalInputTokens: number;
  messageCount: number;
  toolCount: number;
}

export interface PrefixComparison {
  classification: PrefixStabilityClassification;
  stablePrefixTokens: number;
  firstDifferenceSection?: "system" | "tools" | "messages";
  firstDifferenceMessageIndex?: number;
  firstDifferenceTokenEstimate?: number;
}

interface SerializedPrefix {
  systemJson: string;
  toolsJson: string;
  messageJsons: string[];
}

const serializedSnapshots = new WeakMap<PrefixSnapshot, SerializedPrefix>();

export function buildPrefixSnapshot(input: {
  messages: readonly ModelInputMessage[];
  tools: readonly ModelToolContract[];
}): PrefixSnapshot {
  const systemMessages: unknown[] = [];
  const conversationMessages: unknown[] = [];
  for (const message of input.messages) {
    if (message.role === "system") systemMessages.push(message);
    else conversationMessages.push(message);
  }
  const systemJson = canonicalJson(systemMessages);
  const toolsJson = canonicalJson(input.tools);
  const messageJsons = conversationMessages.map(canonicalJson);
  const systemHash = shortHash(systemJson);
  const toolsHash = shortHash(toolsJson);
  const messageHashes = messageJsons.map(shortHash);
  const systemTokens = estimatePrefixTokens(systemJson);
  const toolSchemaTokens = estimatePrefixTokens(toolsJson);
  const messageTokens = messageJsons.map(estimatePrefixTokens);
  const snapshot: PrefixSnapshot = {
    systemHash,
    toolsHash,
    hash: shortHash(`${systemJson}\n${toolsJson}\n${messageJsons.join("\n")}`),
    messageHashes,
    systemTokens,
    toolSchemaTokens,
    messageTokens,
    totalInputTokens: systemTokens + toolSchemaTokens + sum(messageTokens),
    messageCount: conversationMessages.length,
    toolCount: input.tools.length,
  };
  serializedSnapshots.set(snapshot, {
    systemJson,
    toolsJson,
    messageJsons,
  });
  return snapshot;
}

export function comparePrefixSnapshots(
  previous: PrefixSnapshot | undefined,
  current: PrefixSnapshot,
): PrefixComparison {
  if (!previous) {
    return {
      classification: "initial",
      stablePrefixTokens: current.totalInputTokens,
    };
  }
  const previousSerialized = serializedSnapshots.get(previous);
  const currentSerialized = serializedSnapshots.get(current);
  const sameSystem = previous.systemHash === current.systemHash;
  const sameTools = previous.toolsHash === current.toolsHash;
  if (previousSerialized && currentSerialized) {
    return compareSerialized(previousSerialized, currentSerialized, current, sameSystem, sameTools);
  }
  return compareHashesOnly(previous, current, sameSystem, sameTools);
}

function compareSerialized(
  previous: SerializedPrefix,
  current: SerializedPrefix,
  currentSnapshot: PrefixSnapshot,
  sameSystem: boolean,
  sameTools: boolean,
): PrefixComparison {
  if (!sameSystem) {
    return {
      classification: "prefix_changed_system",
      stablePrefixTokens: 0,
      firstDifferenceSection: "system",
      firstDifferenceTokenEstimate: 0,
    };
  }
  if (!sameTools) {
    return {
      classification: "prefix_changed_tools",
      stablePrefixTokens: currentSnapshot.systemTokens,
      firstDifferenceSection: "tools",
      firstDifferenceTokenEstimate: currentSnapshot.systemTokens,
    };
  }
  const minMessages = Math.min(previous.messageJsons.length, current.messageJsons.length);
  let firstDifference = -1;
  for (let index = 0; index < minMessages; index += 1) {
    if (previous.messageJsons[index] !== current.messageJsons[index]) {
      firstDifference = index;
      break;
    }
  }
  if (firstDifference === -1 && current.messageJsons.length >= previous.messageJsons.length) {
    const stable =
      currentSnapshot.systemTokens +
      currentSnapshot.toolSchemaTokens +
      sum(currentSnapshot.messageTokens.slice(0, previous.messageJsons.length));
    if (current.messageJsons.length === previous.messageJsons.length) {
      return {
        classification: "identical",
        stablePrefixTokens: stable,
        firstDifferenceTokenEstimate: stable,
      };
    }
    return {
      classification: "append_only",
      stablePrefixTokens: stable,
      firstDifferenceSection: "messages",
      firstDifferenceMessageIndex: previous.messageJsons.length,
      firstDifferenceTokenEstimate: stable,
    };
  }
  const index = firstDifference === -1 ? minMessages : firstDifference;
  const stableBase =
    currentSnapshot.systemTokens +
    currentSnapshot.toolSchemaTokens +
    sum(currentSnapshot.messageTokens.slice(0, index));
  const previousMessage = previous.messageJsons[index];
  const currentMessage = current.messageJsons[index];
  const commonChars =
    previousMessage !== undefined && currentMessage !== undefined
      ? commonPrefixLength(previousMessage, currentMessage)
      : 0;
  return {
    classification: "messages_changed",
    stablePrefixTokens: stableBase,
    firstDifferenceSection: "messages",
    firstDifferenceMessageIndex: index,
    firstDifferenceTokenEstimate:
      stableBase + estimatePrefixTokens(currentMessage?.slice(0, commonChars) ?? ""),
  };
}

function compareHashesOnly(
  previous: PrefixSnapshot,
  current: PrefixSnapshot,
  sameSystem: boolean,
  sameTools: boolean,
): PrefixComparison {
  if (!sameSystem) {
    return { classification: "prefix_changed_system", stablePrefixTokens: 0, firstDifferenceSection: "system" };
  }
  if (!sameTools) {
    return {
      classification: "prefix_changed_tools",
      stablePrefixTokens: current.systemTokens,
      firstDifferenceSection: "tools",
    };
  }
  if (
    current.messageHashes.length >= previous.messageHashes.length &&
    previous.messageHashes.every((hash, index) => current.messageHashes[index] === hash)
  ) {
    const stable =
      current.systemTokens + current.toolSchemaTokens + sum(previous.messageTokens);
    if (current.messageHashes.length === previous.messageHashes.length) {
      return { classification: "identical", stablePrefixTokens: stable };
    }
    return {
      classification: "append_only",
      stablePrefixTokens: stable,
      firstDifferenceSection: "messages",
      firstDifferenceMessageIndex: previous.messageHashes.length,
      firstDifferenceTokenEstimate: stable,
    };
  }
  let index = 0;
  while (
    index < previous.messageHashes.length &&
    index < current.messageHashes.length &&
    previous.messageHashes[index] === current.messageHashes[index]
  ) {
    index += 1;
  }
  return {
    classification: "messages_changed",
    stablePrefixTokens:
      current.systemTokens + current.toolSchemaTokens + sum(current.messageTokens.slice(0, index)),
    firstDifferenceSection: "messages",
    firstDifferenceMessageIndex: index,
  };
}

export function estimatePrefixTokens(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const character of text) {
    if ((character.codePointAt(0) ?? 0) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.5);
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index += 1;
  return index;
}

function sum(values: readonly number[]): number {
  return values.reduce((accumulator, value) => accumulator + value, 0);
}
