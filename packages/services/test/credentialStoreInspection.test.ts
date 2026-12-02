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

test("inspectStore 标记无法解密的 legacy safeStorage 存储", async () => {
  const fixture = await setup();
  try {
    await writeFile(fixture.file, JSON.stringify({ token: legacyValue }));
    const service = createCredentialService({ cipherProvider: cipher({ failDecrypt: true }) });
    const result = await service.inspectStore();
    assert.equal(result.status, "legacy-safe-storage");
    if (result.status !== "legacy-safe-storage") return;
    assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
  } finally {
    await fixture.dispose();
  }
});

test("inspectStore 不把可迁移的 legacy safeStorage 记录标记为损坏", async () => {
  const fixture = await setup();
  try {
    await writeFile(fixture.file, JSON.stringify({ token: legacyValue }));
    const service = createCredentialService({ cipherProvider: cipher() });
    assert.deepEqual(await service.inspectStore(), { status: "healthy" });
  } finally {
    await fixture.dispose();
  }
});

test("recoverStore 对 legacy-safe-storage 指纹执行确认恢复", async () => {
  const fixture = await setup();
  try {
    await writeFile(fixture.file, JSON.stringify({ token: legacyValue }));
    const service = createCredentialService({ cipherProvider: cipher({ failDecrypt: true }) });
    const inspection = await service.inspectStore();
    assert.equal(inspection.status, "legacy-safe-storage");
    if (inspection.status !== "legacy-safe-storage") return;
    const recovered = await service.recoverStore(inspection.fingerprint);
    assert.equal(recovered.status, "recovered");
    assert.deepEqual(JSON.parse(await readFile(fixture.file, "utf8")), {});
  } finally {
    await fixture.dispose();
  }
});
