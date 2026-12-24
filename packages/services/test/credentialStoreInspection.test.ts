import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createCredentialService } from "../src/credential/credentialService.js";
import { getAppConfigDir, setDataBaseDir } from "../src/paths.js";

const legacyValue = `enc:v2:${Buffer.from("legacy-ciphertext", "utf8").toString("base64url")}`;

function cipher(options: { failDecrypt?: boolean } = {}) {
  return {
    needsMigration: (value: string) =>
      value.startsWith("enc:v2:") &&
      !value.startsWith("enc:v2:os:") &&
      !value.startsWith("enc:v2:env:"),
    encrypt: async (value: string) => `enc:v2:os:${value}`,
    decrypt: async (value: string) => {
      if (options.failDecrypt) {
        throw Object.assign(new Error("legacy keychain unavailable"), {
          code: "ZCODE_CREDENTIAL_DECRYPT_FAILED",
        });
      }
      return value;
    },
  };
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "credential-store-inspection-"));
  setDataBaseDir(dir);
  const configDir = getAppConfigDir();
  await mkdir(configDir, { recursive: true });
  const file = join(configDir, "credentials.json");
  return {
    file,
    async dispose() {
      setDataBaseDir(null);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("legacy safeStorage 单条解不开时 inspectStore 仍判 healthy，load 只跳过单条且保留原文件", async () => {
  const fixture = await setup();
  try {
    const original = JSON.stringify({ token: legacyValue });
    await writeFile(fixture.file, original);
    const service = createCredentialService({ cipherProvider: cipher({ failDecrypt: true }) });
    assert.deepEqual(await service.inspectStore(), { status: "healthy" });
    assert.equal(await service.load("token"), null);
    assert.equal(await readFile(fixture.file, "utf8"), original);
  } finally {
    await fixture.dispose();
  }
});

test("inspectStore 不把可解密的 legacy safeStorage 记录标记为损坏", async () => {
  const fixture = await setup();
  try {
    await writeFile(fixture.file, JSON.stringify({ token: legacyValue }));
    const service = createCredentialService({ cipherProvider: cipher() });
    assert.deepEqual(await service.inspectStore(), { status: "healthy" });
  } finally {
    await fixture.dispose();
  }
});

test("recoverStore 拒绝清空仅含 legacy safeStorage 的完好 JSON（指纹匹配也不清库）", async () => {
  const fixture = await setup();
  try {
    const original = JSON.stringify({ token: legacyValue });
    await writeFile(fixture.file, original);
    const service = createCredentialService({ cipherProvider: cipher({ failDecrypt: true }) });
    const crypto = await import("node:crypto");
    const fingerprint = crypto.createHash("sha256").update(original).digest("hex");
    const recovered = await service.recoverStore(fingerprint);
    assert.equal(recovered.status, "changed");
    assert.equal(await readFile(fixture.file, "utf8"), original);
  } finally {
    await fixture.dispose();
  }
});

test("JSON 真正损坏时手动 recoverStore 仍可用且保留备份", async () => {
  const fixture = await setup();
  try {
    await writeFile(fixture.file, "{broken-json");
    const service = createCredentialService({ cipherProvider: cipher() });
    const inspected = await service.inspectStore();
    assert.equal(inspected.status, "corrupt");
    if (inspected.status !== "corrupt") return;
    const recovered = await service.recoverStore(inspected.fingerprint);
    assert.equal(recovered.status, "recovered");
    assert.deepEqual(JSON.parse(await readFile(fixture.file, "utf8")), {});
  } finally {
    await fixture.dispose();
  }
});
