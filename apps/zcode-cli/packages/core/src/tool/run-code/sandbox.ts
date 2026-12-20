import { stripTypeScriptTypes } from "node:module";
import { Worker } from "node:worker_threads";
import type { RunCodeChildCall, RunCodeOutput } from "@zcode/contracts";
import type { ToolExecutionResult } from "../types.js";

const MAX_LOG_BYTES = 64 * 1024;
const MAX_RESULT_CHARS = 120_000;

const WORKER_SOURCE = String.raw`
const { parentPort } = require("node:worker_threads");
const vm = require("node:vm");

const pending = new Map();
let nextCallId = 1;

function callTool(name, input) {
  return new Promise((resolve, reject) => {
    const id = nextCallId++;
    pending.set(id, { resolve, reject });
    try {
      parentPort.postMessage({ type: "call", id, name, input });
    } catch (error) {
      pending.delete(id);
      reject(new Error("Tool input is not structured-clone serializable: " + String(error && error.message || error)));
    }
  });
}

const logs = [];
let logBytes = 0;

function formatArg(value) {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || value.name + ": " + value.message;
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

function recordLog(level, args) {
  if (logBytes >= ${MAX_LOG_BYTES}) return;
  const line = (level === "log" ? "" : "[" + level + "] ") + args.map(formatArg).join(" ");
  const clipped = line.length > 4000 ? line.slice(0, 4000) + "…" : line;
  const bytes = Buffer.byteLength(clipped, "utf8") + 1;
  if (logBytes + bytes > ${MAX_LOG_BYTES}) {
    const remaining = Math.max(0, ${MAX_LOG_BYTES} - logBytes);
    if (remaining > 32) logs.push(clipped.slice(0, remaining - 16) + "…[logs truncated]");
    logBytes = ${MAX_LOG_BYTES};
    return;
  }
  logs.push(clipped);
  logBytes += bytes;
}

function serializeResult(value) {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  if (value instanceof Error) return (value.stack || value.name + ": " + value.message);
  if (typeof value === "bigint") return value.toString() + "n";
  if (typeof value === "function") return "[Function " + (value.name || "anonymous") + "]";
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch (error) {
    return String(value) + " (result is not JSON-serializable: " + String(error && error.message || error) + ")";
  }
}

function serializeError(error) {
  if (error && typeof error === "object") {
    return {
      name: typeof error.name === "string" ? error.name : "Error",
      message: typeof error.message === "string" ? error.message : String(error),
      ...(typeof error.code === "string" ? { code: error.code } : {}),
      ...(typeof error.stack === "string" ? { stack: error.stack.slice(0, 4000) } : {}),
    };
  }
  return { name: "Error", message: String(error) };
}

parentPort.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "tool_result") {
    const slot = pending.get(message.id);
    if (!slot) return;
    pending.delete(message.id);
    if (message.ok) {
      slot.resolve(message.value);
    } else {
      const error = new Error(message.error && message.error.message || "Tool call failed");
      if (message.error && typeof message.error.code === "string") error.code = message.error.code;
      slot.reject(error);
    }
    return;
  }
  if (message.type !== "run") return;
  run(message).catch((error) => {
    parentPort.postMessage({ type: "done", logs: logs.join("\n"), error: serializeError(error), childCalls: [] });
  });
});

async function run(message) {
  const sandbox = Object.create(null);
  const context = vm.createContext(sandbox, {
    name: "run_code",
    codeGeneration: { strings: false, wasm: false },
  });
  // Install bridges through a context-realm factory: user code only ever sees
  // functions created in the sandbox realm, so .constructor cannot reach the
  // worker's Function constructor (which would expose process/getBuiltinModule).
  const install = vm.runInContext(
    "(bridges) => {" +
      "const callTool = bridges.callTool;" +
      "const recordLog = bridges.recordLog;" +
      "const hostSetTimeout = bridges.setTimeout;" +
      "const hostClearTimeout = bridges.clearTimeout;" +
      "const names = Object.freeze(bridges.names.slice());" +
      "const tools = new Proxy(Object.create(null), {" +
        "get(_target, prop) {" +
          "if (prop === 'call') return (name, input) => callTool(String(name), input);" +
          "if (prop === 'list') return () => names.slice();" +
          "if (typeof prop !== 'string' || prop === 'then' || prop === 'toJSON') return undefined;" +
          "return (input) => callTool(prop, input);" +
        "}," +
        "ownKeys() { return names.slice(); }," +
        "getOwnPropertyDescriptor(_target, prop) { return typeof prop === 'string' && names.includes(prop) ? { enumerable: true, configurable: true } : undefined; }" +
      "});" +
      "globalThis.tools = tools;" +
      "globalThis.console = Object.freeze({" +
        "log: (...args) => recordLog('log', args)," +
        "info: (...args) => recordLog('info', args)," +
        "warn: (...args) => recordLog('warn', args)," +
        "error: (...args) => recordLog('error', args)," +
        "debug: (...args) => recordLog('debug', args)," +
      "});" +
      "globalThis.setTimeout = (fn, ms, ...args) => hostSetTimeout(fn, ms, ...args);" +
      "globalThis.clearTimeout = (handle) => hostClearTimeout(handle);" +
      "return tools;" +
    "}",
    context,
  );
  install({
    callTool,
    recordLog,
    setTimeout: (fn, ms, ...args) => setTimeout(fn, Math.max(0, Number(ms) || 0), ...args),
    clearTimeout: (handle) => clearTimeout(handle),
    names: Array.isArray(message.toolNames) ? message.toolNames : [],
  });
  const script = new vm.Script(message.code, {
    filename: "run_code.ts",
  });
  let value;
  try {
    value = await script.runInContext(context);
  } catch (error) {
    parentPort.postMessage({
      type: "done",
      logs: logs.join("\n"),
      error: serializeError(error),
      childCalls: [],
    });
    return;
  }
  let serialized = serializeResult(value);
  if (typeof serialized === "string" && serialized.length > ${MAX_RESULT_CHARS}) {
    serialized = serialized.slice(0, ${MAX_RESULT_CHARS}) + "\n…[result truncated]";
  }
  parentPort.postMessage({
    type: "done",
    ...(serialized !== undefined ? { result: serialized } : {}),
    logs: logs.join("\n"),
    childCalls: [],
  });
}
`;

export interface RunCodeSandboxInput {
  code: string;
  toolNames: readonly string[];
  parentToolCallId: string;
  timeoutMs: number;
  signal: AbortSignal;
  maxChildCalls?: number;
  callTool: (
    name: string,
    input: unknown,
    options: { toolCallId: string; signal: AbortSignal },
  ) => Promise<ToolExecutionResult>;
}

export async function runCodeInWorker(input: RunCodeSandboxInput): Promise<RunCodeOutput> {
  const prepared = prepareCode(input.code);
  if (prepared.error) {
    return { logs: "", error: prepared.error, childCalls: [] };
  }
  if (input.signal.aborted) {
    return { logs: "", error: { name: "AbortError", message: "run_code was cancelled", code: "aborted" }, childCalls: [] };
  }
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
  });
  const childCalls: RunCodeChildCall[] = [];
  const maxChildCalls = input.maxChildCalls ?? 64;
  let callSequence = 0;
  let settled = false;
  const abortController = new AbortController();

  return await new Promise<RunCodeOutput>((resolve) => {
    const finish = (output: RunCodeOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal.removeEventListener("abort", onAbort);
      abortController.abort();
      void worker.terminate().catch(() => undefined);
      resolve(output);
    };
    const onAbort = () => {
      finish({
        logs: "",
        error: { name: "AbortError", message: "run_code was cancelled", code: "aborted" },
        childCalls,
      });
    };
    const timer = setTimeout(() => {
      finish({
        logs: "",
        error: {
          name: "TimeoutError",
          message: `run_code timed out after ${input.timeoutMs}ms`,
          code: "timeout",
        },
        childCalls,
      });
    }, input.timeoutMs);
    timer.unref?.();
    input.signal.addEventListener("abort", onAbort, { once: true });

    worker.on("message", (message: unknown) => {
      if (!message || typeof message !== "object") return;
      const payload = message as {
        type?: string;
        id?: number;
        name?: string;
        input?: unknown;
        ok?: boolean;
        value?: unknown;
        error?: { name?: string; message?: string; stack?: string; code?: string };
        logs?: string;
        result?: string;
        childCalls?: RunCodeChildCall[];
      };
      if (payload.type === "call") {
        void handleChildCall(payload).catch(() => undefined);
        return;
      }
      if (payload.type !== "done") return;
      finish({
        ...(payload.result !== undefined ? { result: payload.result } : {}),
        logs: payload.logs ?? "",
        ...(payload.error
          ? {
              error: {
                name: payload.error.name ?? "Error",
                message: payload.error.message ?? "run_code failed",
                ...(payload.error.stack ? { stack: payload.error.stack } : {}),
                ...(payload.error.code ? { code: payload.error.code } : {}),
              },
            }
          : {}),
        childCalls,
      });
    });
    worker.on("error", (error) => {
      finish({
        logs: "",
        error: {
          name: error.name || "Error",
          message: error.message || String(error),
          stack: error.stack?.slice(0, 4000),
        },
        childCalls,
      });
    });
    worker.on("exit", (code) => {
      if (settled) return;
      finish({
        logs: "",
        error:
          code === 0
            ? { name: "Error", message: "run_code worker exited without a result" }
            : { name: "Error", message: `run_code worker exited with code ${code}` },
        childCalls,
      });
    });
    worker.postMessage({ type: "run", code: prepared.code, toolNames: input.toolNames });

    async function handleChildCall(payload: { id?: number; name?: string; input?: unknown }) {
      const respond = (ok: boolean, valueOrError: unknown) => {
        if (settled) return;
        try {
          worker.postMessage(
            ok
              ? { type: "tool_result", id: payload.id, ok: true, value: valueOrError }
              : { type: "tool_result", id: payload.id, ok: false, error: valueOrError },
          );
        } catch {
          worker.postMessage({
            type: "tool_result",
            id: payload.id,
            ok: false,
            error: { message: "Tool result is not structured-clone serializable" },
          });
        }
      };
      const name = typeof payload.name === "string" ? payload.name : "";
      if (!name || !input.toolNames.includes(name)) {
        respond(false, { message: `Tool is not available inside run_code: ${name || "(empty)"}`, code: "tool_not_available" });
        return;
      }
      if (callSequence >= maxChildCalls) {
        respond(false, { message: `run_code child tool call limit (${maxChildCalls}) reached`, code: "child_call_limit" });
        return;
      }
      const seq = ++callSequence;
      const childCallId = `${input.parentToolCallId}:rc:${seq}`;
      const startedAt = Date.now();
      const result = await input.callTool(name, payload.input, {
        toolCallId: childCallId,
        signal: abortController.signal,
      });
      childCalls.push({
        toolCallId: childCallId,
        tool: name,
        success: result.success,
        durationMs: Date.now() - startedAt,
        ...(result.error?.message ? { error: result.error.message.slice(0, 500) } : {}),
      });
      if (result.success) {
        respond(true, result.output === undefined ? null : result.output);
        return;
      }
      respond(false, {
        message: result.error?.message ?? `${name} failed`,
        ...(result.error?.type ? { code: result.error.type } : {}),
      });
    }
  });
}

function prepareCode(code: string): {
  code: string;
  error?: RunCodeOutput["error"];
} {
  const strip = stripTypeScriptTypes as
    | ((source: string, options?: { mode?: "strip" | "transform" }) => string)
    | undefined;
  if (typeof strip !== "function") {
    return { code, error: { name: "SyntaxError", message: "TypeScript stripping is unavailable in this Node runtime" } };
  }
  try {
    const wrapped = `(async () => {\n${code}\n})()`;
    return { code: strip(wrapped, { mode: "transform" }) };
  } catch (error) {
    return {
      code,
      error: {
        name: "SyntaxError",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
