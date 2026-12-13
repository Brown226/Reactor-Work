import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  createServerRulesSyncService,
  mergeRulesIntoAgents,
  renderRulesBlock,
} from "../src/server-rules/serverRulesSyncService.js";

const dirs: string[] = [];

async function makeDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reactor-rules-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeServer(rules: () => Promise<{ version: string; rules: unknown[] }>) {
  return {
    withSession: async (operation: (session: never) => Promise<unknown>) =>
      operation({
        accessToken: "token",
        client: { rules: async () => rules() },
      } as never),
  };
}

describe("serverRulesSyncService", () => {
  it("把规则写进 AGENTS.md 托管区块并保留用户内容", async () => {
    const dir = await makeDir();
    const agentsFilePath = join(dir, "AGENTS.md");
    await writeFile(agentsFilePath, "# 我的偏好\n\n回答用中文。\n", "utf8");

    const service = createServerRulesSyncService({
      reactorServer: fakeServer(async () => ({
        version: "v1",
        rules: [
          { id: "r1", name: "安全红线", content: "不得外传源码。", required: true },
          { id: "r2", name: "提交规范", content: "提交信息用中文。", required: false },
        ],
      })) as never,
      rootDir: join(dir, "server-rules"),
      agentsFilePath,
      refreshIntervalMs: 0,
    });

    await service.start();
    service.dispose();

    const content = await readFile(agentsFilePath, "utf8");
    expect(content).toContain("# 我的偏好");
    expect(content).toContain("回答用中文。");
    expect(content).toContain("<!-- reactor:server-rules:begin -->");
    expect(content).toContain("### 1. 安全红线（强制）");
    expect(content).toContain("不得外传源码。");
    expect(content).toContain("### 2. 提交规范（可选）");
    expect(content).toContain("<!-- reactor:server-rules:end -->");
    expect(service.getRules()).toHaveLength(2);
  });

  it("服务端 200 后整体替换：删掉的规则不残留", async () => {
    const dir = await makeDir();
    const agentsFilePath = join(dir, "AGENTS.md");
    let rules = [
      { id: "r1", name: "旧规则", content: "旧内容", required: true },
      { id: "r2", name: "保留规则", content: "保留内容", required: false },
    ];
    const service = createServerRulesSyncService({
      reactorServer: fakeServer(async () => ({ version: "v1", rules })) as never,
      rootDir: join(dir, "server-rules"),
      agentsFilePath,
      refreshIntervalMs: 0,
    });

    await service.start();
    rules = [{ id: "r2", name: "保留规则", content: "保留内容", required: false }];
    await service.refresh();
    service.dispose();

    const content = await readFile(agentsFilePath, "utf8");
    expect(content).not.toContain("旧规则");
    expect(content).toContain("保留规则");
    expect(service.getRules()).toHaveLength(1);
  });

  it("拉取失败保留上一份内容", async () => {
    const dir = await makeDir();
    const agentsFilePath = join(dir, "AGENTS.md");
    let fail = false;
    const service = createServerRulesSyncService({
      reactorServer: fakeServer(async () => {
        if (fail) throw new Error("network down");
        return {
          version: "v1",
          rules: [{ id: "r1", name: "规则", content: "正文", required: true }],
        };
      }) as never,
      rootDir: join(dir, "server-rules"),
      agentsFilePath,
      refreshIntervalMs: 0,
    });

    await service.start();
    fail = true;
    await service.refresh();
    service.dispose();

    const content = await readFile(agentsFilePath, "utf8");
    expect(content).toContain("正文");
  });

  it("clear 移除托管区块、保留用户内容", async () => {
    const dir = await makeDir();
    const agentsFilePath = join(dir, "AGENTS.md");
    await writeFile(agentsFilePath, "用户自己的话\n", "utf8");
    const service = createServerRulesSyncService({
      reactorServer: fakeServer(async () => ({
        version: "v1",
        rules: [{ id: "r1", name: "规则", content: "正文", required: true }],
      })) as never,
      rootDir: join(dir, "server-rules"),
      agentsFilePath,
      refreshIntervalMs: 0,
    });

    await service.start();
    await service.clear();
    service.dispose();

    const content = await readFile(agentsFilePath, "utf8");
    expect(content).toBe("用户自己的话\n");
  });

  it("区块渲染对空规则返回 null，合并时只保留用户内容", () => {
    expect(renderRulesBlock([])).toBeNull();
    expect(mergeRulesIntoAgents("用户内容\n", null)).toBe("用户内容\n");
  });
});
