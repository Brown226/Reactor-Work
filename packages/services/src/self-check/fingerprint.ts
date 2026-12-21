import { createHash } from "node:crypto";

/** 稳定 JSON：对象 key 排序，数组保持顺序；undefined 省略。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export interface FingerprintParts {
  toolId: string;
  toolVersion: string;
  templateId?: string | null;
  templateVersion?: string;
  params: Record<string, unknown>;
  inputManifest: unknown;
  artifacts: Array<{ id?: string; kind?: string; sha256?: string; sizeBytes?: number; itemCount?: number }>;
}

/**
 * 本地结果指纹：规范化 JSON 后 sha256（64 位小写 hex）。
 * 只用于比对文件是否变化，不是防篡改/电子签章。
 */
export function computeResultFingerprint(parts: FingerprintParts): string {
  return sha256Hex(
    canonicalJson({
      toolId: parts.toolId,
      toolVersion: parts.toolVersion,
      templateId: parts.templateId ?? null,
      templateVersion: parts.templateVersion ?? "",
      params: parts.params,
      inputManifest: parts.inputManifest,
      artifacts: parts.artifacts.map((item) => ({
        id: item.id ?? "",
        kind: item.kind ?? "",
        sha256: item.sha256 ?? "",
        sizeBytes: item.sizeBytes ?? 0,
        itemCount: item.itemCount ?? 0,
      })),
    }),
  );
}