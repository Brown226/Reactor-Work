type JsonRecord = Record<string, unknown>;

/**
 * Conservative lossless type repair for deferred tool inputs.
 * Handles common model mistakes for tools invoked through DeferredToolCall:
 * numeric strings, boolean strings, JSON-encoded objects/arrays, single-value
 * arrays wrapped around objects, and single-property object wrappers around arrays.
 */
export function coerceDeferredToolInput(input: unknown, schema: unknown): unknown {
  return coerceValue(input, schema, 0);
}

function coerceValue(value: unknown, schema: unknown, depth: number): unknown {
  if (depth > 8 || !isRecord(schema)) return value;
  const types = schemaTypes(schema);
  if (types.includes("object")) return coerceObject(value, schema, depth);
  if (types.includes("array")) return coerceArray(value, schema, depth);
  if (types.includes("number") || types.includes("integer")) {
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && (types.includes("number") || Number.isInteger(parsed))) {
        return parsed;
      }
    }
    return value;
  }
  if (types.includes("boolean") && typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (lowered === "true") return true;
    if (lowered === "false") return false;
  }
  return value;
}

function coerceObject(value: unknown, schema: JsonRecord, depth: number): unknown {
  let current = value;
  if (typeof current === "string") {
    const parsed = parseJson(current);
    if (isRecord(parsed)) current = parsed;
  } else if (Array.isArray(current) && current.length === 1 && isRecord(current[0])) {
    current = current[0];
  }
  if (!isRecord(current)) return value;
  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  if (!properties) return current;
  const next: JsonRecord = { ...current };
  for (const [key, propertySchema] of Object.entries(properties)) {
    if (key in next) next[key] = coerceValue(next[key], propertySchema, depth + 1);
  }
  return next;
}

function coerceArray(value: unknown, schema: JsonRecord, depth: number): unknown {
  let current = value;
  if (typeof current === "string") {
    const parsed = parseJson(current);
    if (Array.isArray(parsed)) current = parsed;
  } else if (isRecord(current)) {
    const keys = Object.keys(current);
    if (keys.length === 1) {
      const inner = current[keys[0]!];
      if (Array.isArray(inner)) current = inner;
      else if (keys[0] === "value" || keys[0] === "items" || keys[0] === "values") {
        current = [inner];
      }
    }
  }
  if (!Array.isArray(current)) {
    if (current === undefined || current === null) return value;
    current = [current];
  }
  const itemSchema =
    isRecord(schema.items) && !Array.isArray(schema.items) ? schema.items : undefined;
  return (current as unknown[]).map((item) => coerceValue(item, itemSchema, depth + 1));
}

function schemaTypes(schema: JsonRecord): string[] {
  const type = schema.type;
  if (typeof type === "string") return [type];
  if (Array.isArray(type)) return type.filter((entry): entry is string => typeof entry === "string");
  if (isRecord(schema.properties)) return ["object"];
  if (schema.items !== undefined) return ["array"];
  return [];
}

function parseJson(value: string): unknown {
  if (!value.startsWith("{") && !value.startsWith("[")) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
