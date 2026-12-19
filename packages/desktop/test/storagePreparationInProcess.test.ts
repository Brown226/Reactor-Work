import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import manifest from "../../../native/storage-prep/src/migrations_manifest.json" with { type: "json" };
import { probeSessionStorageInProcess } from "../src/host/database-startup/storagePreparationProcesses.js";

const homes: string[] = [];

function createHome(): string {
  const home = mkdtempSync(join(tmpdir(), "reactor-storage-prep-"));
  homes.push(home);
  return home;
}

function createMigratedSessionDb(
  home: string,
  options: { skippedId?: string; badChecksumId?: string } = {},
): string {
  const directory = join(home, ".reactor", "cli", "db");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "db.sqlite");
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE schema_migration (id TEXT PRIMARY KEY, checksum TEXT NOT NULL)");
    const insert = db.prepare("INSERT INTO schema_migration (id, checksum) VALUES (?, ?)");
    for (const migration of manifest.migrations) {
      if (migration.id === options.skippedId) continue;
      insert.run(
        migration.id,
        migration.id === options.badChecksumId ? "stale-checksum" : migration.checksum,
      );
    }
  } finally {
    db.close();
  }
  return path;
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("in-process session storage probe", () => {
  it("validates WAL + schema_migration checksums and aliases without spawning a sidecar", () => {
    const home = createHome();
    const path = createMigratedSessionDb(home);
    const result = probeSessionStorageInProcess({
      USERPROFILE: home,
      ZCODE_DATA_BASE_DIR: home,
    });
    expect(result).toEqual({ status: "ready", path });
  });

  it("falls back when a migration is pending or its checksum mismatches", () => {
    const pendingHome = createHome();
    createMigratedSessionDb(pendingHome, { skippedId: manifest.migrations[3]!.id });
    expect(
      probeSessionStorageInProcess({ USERPROFILE: pendingHome, ZCODE_DATA_BASE_DIR: pendingHome }),
    ).toEqual({ status: "fallback", reason: `pending_migration:${manifest.migrations[3]!.id}` });

    const checksumHome = createHome();
    createMigratedSessionDb(checksumHome, { badChecksumId: manifest.migrations[2]!.id });
    expect(
      probeSessionStorageInProcess({
        USERPROFILE: checksumHome,
        ZCODE_DATA_BASE_DIR: checksumHome,
      }),
    ).toEqual({ status: "fallback", reason: `checksum_mismatch:${manifest.migrations[2]!.id}` });
  });

  it("honors explicit env/config overrides and missing databases by falling back", () => {
    const home = createHome();
    createMigratedSessionDb(home);
    expect(
      probeSessionStorageInProcess({ USERPROFILE: home, ZCODE_SESSION_DB_PATH: "custom.sqlite" }),
    ).toEqual({ status: "fallback", reason: "env_override" });

    const legacyConfigDir = join(home, ".zcode", "cli");
    mkdirSync(legacyConfigDir, { recursive: true });
    writeFileSync(
      join(legacyConfigDir, "config.json"),
      JSON.stringify({ storage: { sessionDbPath: "custom.sqlite" } }),
    );
    expect(probeSessionStorageInProcess({ USERPROFILE: home })).toEqual({
      status: "fallback",
      reason: "config_override",
    });

    const emptyHome = createHome();
    expect(probeSessionStorageInProcess({ USERPROFILE: emptyHome })).toEqual({
      status: "fallback",
      reason: "db_missing",
    });
  });

  it("uses ZCODE_DATA_BASE_DIR over USERPROFILE when resolving the default database", () => {
    const home = createHome();
    const dataBase = createHome();
    const path = createMigratedSessionDb(dataBase);
    expect(
      probeSessionStorageInProcess({ USERPROFILE: home, ZCODE_DATA_BASE_DIR: dataBase }),
    ).toEqual({ status: "ready", path });
  });
});
