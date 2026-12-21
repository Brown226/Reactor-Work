import { DEFERRED_TOOL_CALL_NAME, RUN_CODE_TOOL_NAME, TOOL_SEARCH_NAME } from "@zcode/contracts";

export interface RunCodeCatalogTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

const MAX_CATALOG_CHARS = 14_000;
const MAX_PARAM_CHARS = 900;

export function isRunCodeHiddenToolName(name: string): boolean {
  return name === RUN_CODE_TOOL_NAME || name === TOOL_SEARCH_NAME || name === DEFERRED_TOOL_CALL_NAME;
}

/**
 * Build the compact typed catalog shown in run_code's provider description.
 * Signatures are intentionally lossy on prose: types and required keys are kept,
 * long descriptions and deeply nested schemas are summarized to protect prefix budget.
 */
export function buildRunCodeDescription(
  tools: readonly RunCodeCatalogTool[],
  maxCatalogChars = MAX_CATALOG_CHARS,
): string {
  const lines: string[] = [];
  let used = 0;
  const overflowNames: string[] = [];
  for (const tool of tools) {
    if (isRunCodeHiddenToolName(tool.name)) continue;
    const signature = `${tool.name}(input${compactInputType(tool.inputSchema)}): Promise<unknown>`;
    const hint = firstSentence(tool.description);
    const line = hint ? `${signature} // ${hint}` : signature;
    if (used + line.length + 1 > maxCatalogChars) {
      overflowNames.push(tool.name);
      continue;
    }
    lines.push(line);
    used += line.length + 1;
  }
  if (overflowNames.length > 0) {
    const remaining = `Additional tools callable via tools.call(name, input): ${overflowNames.join(", ")}`;
    lines.push(remaining.length > 600 ? `${remaining.slice(0, 580)}…` : remaining);
  }
  return [
    "Execute TypeScript or JavaScript in an isolated worker to orchestrate tool calls in one step.",
    "Tools are available as async functions on `tools` (or via `tools.call(name, input)`). Each call returns the tool's structured output; failures throw Error objects you can catch.",
    "Catalog of available tools:",
    "```ts",
    "declare const tools: {",
    ...lines.map((line) => `  ${line};`),
    "};",
    "```",
    "Rules:",
    "- Write `return value` to return the final result (objects are serialized as JSON). `console.log` output is captured.",
    "- The worker has no require/process/fs/network access; use the provided tools for all filesystem, shell, web, MCP and session actions.",
    "- Every nested tool call still goes through normal validation, hooks, permission prompts, cancellation and output budgets.",
    "- Optional `timeout_ms` overrides the default 60000 ms timeout (max 120000 ms). Top-level awaits are supported.",
  ].join("\n");
}

export function compactInputType(schema: Record<string, unknown> | undefined): string {
  if (!schema || schema.type !== "object") return ": unknown";
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter(isString) : []);
  const entries = Object.entries(properties);
  const shown = entries.slice(0, 16);
  const parts = shown.map(([key, value]) => {
    const optional = required.has(key) ? "" : "?";
    return `${safePropName(key)}${optional}: ${compactSchemaType(value, 2)}`;
  });
  if (entries.length > shown.length) parts.push(`/* ${entries.length - shown.length} more keys */`);
  const text = `: { ${parts.join("; ")} }`;
  return text.length > MAX_PARAM_CHARS ? `${text.slice(0, MAX_PARAM_CHARS)}… }` : text;
}

function compactSchemaType(schema: unknown, depth: number): string {
  if (!isRecord(schema) || depth <= 0) return "unknown";
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const variants = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : undefined;
  if (variants) {
    const types = unique(variants.slice(0, 4).map((variant) => compactSchemaType(variant, depth - 1)));
    return types.join(" | ");
  }
  const rawType = schema.type;
  const types = Array.isArray(rawType) ? rawType.filter(isString) : typeof rawType === "string" ? [rawType] : [];
  if (types.includes("null")) {
    const rest = types.filter((type) => type !== "null");
    const base = rest.length === 0 ? "null" : `${rest.map((type) => compactByType(type, schema, depth)).join(" | ")} | null`;
    return base;
  }
  if (types.length === 1) return compactByType(types[0]!, schema, depth);
  if (types.length > 1) {
    return types.map((type) => compactByType(type, schema, depth)).join(" | ");
  }
  if (isRecord(schema.properties)) return compactInputType(schema).replace(/^:\s*/, "");
  if (schema.items !== undefined) return `${compactSchemaType(schema.items, depth - 1)}[]`;
  return "unknown";
}

function compactByType(type: string, schema: Record<string, unknown>, depth: number): string {
  if (type === "string") return "string";
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "boolean";
  if (type === "null") return "null";
  if (type === "array") {
    return schema.items === undefined ? "unknown[]" : `${compactSchemaType(schema.items, depth - 1)}[]`;
  }
  if (type === "object") {
    if (isRecord(schema.properties)) {
      const inner = compactInputType(schema).replace(/^:\s*/, "");
      if (depth <= 1) return "Record<string, unknown>";
      return inner;
    }
    if (isRecord(schema.additionalProperties)) {
      return `Record<string, ${compactSchemaType(schema.additionalProperties, depth - 1)}>`;
    }
    return "Record<string, unknown>";
  }
  return "unknown";
}

function safePropName(key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
}

function firstSentence(description: string | undefined): string {
  if (!description) return "";
  const firstLine = description.split(/\r?\n/)[0]?.trim() ?? "";
  const sentence = firstLine.split(/(?<=[.!?。！？])\s/)[0]?.trim() ?? firstLine;
  return sentence.length > 140 ? `${sentence.slice(0, 137)}…` : sentence;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}
