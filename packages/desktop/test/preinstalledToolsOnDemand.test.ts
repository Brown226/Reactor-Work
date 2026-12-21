import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const children: Array<{
    pid: number;
    messages: Array<Record<string, unknown>>;
    emit: (event: string, ...args: unknown[]) => boolean;
  }> = [];
  let nextPid = 4100;

  const createChild = () => {
    const emitter = new EventEmitter();
    const child = {
      pid: nextPid++,
      messages: [] as Array<Record<string, unknown>>,
      on: emitter.on.bind(emitter),
      once: emitter.once.bind(emitter),
      emit: emitter.emit.bind(emitter),
      postMessage(message: Record<string, unknown>) {
        child.messages.push(message);
        if (message.type === "initialize") {
          queueMicrotask(() => child.emit("message", { type: "initialized" }));
          return;
        }
        if (message.type === "get-state" || message.type === "command") {
          queueMicrotask(() =>
            child.emit("message", {
              type: "state",
              requestId: message.requestId,
              state: { autoInstallEnabled: true, tools: [] },
            }),
          );
          return;
        }
        if (message.type === "dispose") {
          queueMicrotask(() => child.emit("exit", 0));
        }
      },
      kill() {
        queueMicrotask(() => child.emit("exit", 0));
      },
    };
    children.push(child);
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };

  return {
    handlers,
    children,
    fork: vi.fn(() => createChild()),
  };
});

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      mocks.handlers.delete(channel);
    },
  },
  utilityProcess: {
    fork: (...args: unknown[]) => mocks.fork(...(args as [])),
  },
}));
vi.mock("@desktop/main/desktopRuntimeEnv.js", () => ({
  buildHostProcessEnv: (env: Record<string, string>) => ({ ...env }),
}));
vi.mock("@desktop/main/resourceManagerWindow.js", () => ({
  isMainApplicationWindowWebContents: () => true,
}));

import { PlatformChannels } from "@zcode/shared";
import { spawnPreinstalledToolsProcess } from "../src/preinstalled-tools/mainBridge.js";

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const configuration = {
  dataRoot: "C:\\temp\\reactor-data",
  release: "production" as const,
  tools: null,
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.handlers.clear();
  mocks.children.length = 0;
  mocks.fork.mockClear();
  logger.info.mockClear();
  logger.warn.mockClear();
  logger.error.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("preinstalled-tools on-demand lifecycle", () => {
  it("spawns after the startup delay, retires after 60s idle, and respawns on UI getState without autoPrepare", async () => {
    const handle = spawnPreinstalledToolsProcess({
      hostProcessLocalEnv: {},
      configuration: Promise.resolve(configuration),
      windows: () => [],
      logger,
    });
    expect(mocks.fork).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.fork).toHaveBeenCalledTimes(1);
    expect(mocks.children[0]!.messages[0]).toMatchObject({ type: "initialize", autoPrepare: true });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.children[0]!.messages.some((message) => message.type === "dispose")).toBe(true);

    const handler = mocks.handlers.get(PlatformChannels.GetPreinstalledToolsState);
    expect(handler).toBeTypeOf("function");
    const state = await handler!({ sender: { id: 1 } });
    expect(state).toEqual({ autoInstallEnabled: true, tools: [] });
    expect(mocks.fork).toHaveBeenCalledTimes(2);
    expect(mocks.children[1]!.messages[0]).toMatchObject({ type: "initialize", autoPrepare: false });

    await handle.dispose();
  });

  it("serves an immediate UI query by spawning with autoPrepare=true before the delay elapses", async () => {
    const handle = spawnPreinstalledToolsProcess({
      hostProcessLocalEnv: {},
      configuration: Promise.resolve(configuration),
      windows: () => [],
      logger,
    });
    const state = await handle.getState();
    expect(state).toEqual({ autoInstallEnabled: true, tools: [] });
    expect(mocks.fork).toHaveBeenCalledTimes(1);
    expect(mocks.children[0]!.messages[0]).toMatchObject({ type: "initialize", autoPrepare: true });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.fork).toHaveBeenCalledTimes(1);
    await handle.dispose();
  });
});
