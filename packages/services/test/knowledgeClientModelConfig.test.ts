import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { KnowledgeRuntimeModelConfig } from "@zcode/shared";

import { KnowledgeClient } from "../src/knowledge/knowledgeClient.js";

const fakeSidecar = String.raw`
const fs = require("node:fs");
const readline = require("node:readline");
console.log(JSON.stringify({ type: "ready", version: 1 }));
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "kb.models.set") {
    fs.appendFileSync(process.argv[2], JSON.stringify(request.params) + "\n", "utf8");
  }
  console.log(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
});
`;

function config(embeddingModel: string): KnowledgeRuntimeModelConfig {
  return {
    baseUrl: "https://gateway.test",
    apiKey: "test-key",
    embeddingModels: [
      {
        id: `${embeddingModel}@model-id`,
        model: `${embeddingModel}@model-id`,
        displayName: embeddingModel,
        kind: "embedding",
        dimension: 1536,
      },
    ],
    rerankModels: [
      {
        id: "rerank@model-id",
        model: "rerank@model-id",
        displayName: "Rerank",
        kind: "rerank",
      },
    ],
  };
}

test("知识库模型投影：并发 single-flight、变更尾随、登出清空", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "knowledge-model-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sidecarPath = join(directory, "fake-sidecar.cjs");
  const logPath = join(directory, "models.jsonl");
  await writeFile(sidecarPath, fakeSidecar, "utf8");

  let current: KnowledgeRuntimeModelConfig | null = config("embedding-a");
  const client = new KnowledgeClient({
    dataRoot: directory,
    command: { executable: process.execPath, args: [sidecarPath, logPath] },
    getModelConfig: async () => current,
  });
  t.after(() => client.shutdown("dispose"));

  await Promise.all([client.call("kb.list"), client.call("kb.list"), client.call("kb.list")]);
  let lines = (await readFile(logPath, "utf8")).trim().split("\n");
  assert.equal(lines.length, 1, "并发 RPC 只能下发一次模型配置");
  assert.equal((JSON.parse(lines[0]) as { embeddingModels: unknown[] }).embeddingModels.length, 1);

  current = config("embedding-b");
  await client.call("kb.list");
  lines = (await readFile(logPath, "utf8")).trim().split("\n");
  assert.equal(lines.length, 2, "目录变化后必须再同步一次");
  assert.equal(
    (JSON.parse(lines[1]) as { embeddingModels: Array<{ model: string }> }).embeddingModels[0]
      ?.model,
    "embedding-b@model-id",
  );

  current = null;
  await client.call("kb.list");
  lines = (await readFile(logPath, "utf8")).trim().split("\n");
  assert.equal(lines.length, 3, "登出后必须清除服务端运行时模型");
  assert.deepEqual(JSON.parse(lines[2]) as Partial<KnowledgeRuntimeModelConfig>, {
    baseUrl: "",
    apiKey: "",
    embeddingModels: [],
    rerankModels: [],
  });
});
