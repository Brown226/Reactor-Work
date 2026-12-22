// Generates src/migrations_manifest.json from the TypeScript session-store migrations.
// Run from the repository root:
//   pnpm exec tsx native/storage-prep/scripts/gen-migrations-manifest.ts
//   pnpm exec tsx native/storage-prep/scripts/gen-migrations-manifest.ts --check
//
// The Rust sidecar trusts this manifest to decide whether the session database
// is fully migrated. A stale manifest would let it skip a newly added
// TypeScript migration, so `--check` must run before building/packaging the sidecar.
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { SQLITE_MIGRATIONS } from "../../../apps/zcode-cli/packages/adapters/src/storage/session-store/migrations.ts"
import { USER_DATA_DIR_NAME } from "../../../packages/shared/src/user-data-dir.ts"

const migrations = SQLITE_MIGRATIONS.map((migration) => ({
  id: migration.id,
  previousIds: [...(migration.previousIds ?? [])],
  checksum: createHash("sha256").update(migration.sql.trim()).digest("hex"),
}))

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "migrations_manifest.json")
const content = `${JSON.stringify(
  {
    version: 1,
    defaultDbRelativePath: `${USER_DATA_DIR_NAME}/cli/db/db.sqlite`,
    migrations,
  },
  null,
  2,
)}\n`

if (process.argv.includes("--check")) {
  const current = existsSync(out) ? readFileSync(out, "utf8") : ""
  if (current.replace(/\r\n/g, "\n") !== content) {
    console.error(
      `[storage-prep] migrations_manifest.json is stale (${migrations.length} TS migrations). Run: pnpm exec tsx native/storage-prep/scripts/gen-migrations-manifest.ts`,
    )
    process.exit(1)
  }
  console.log(`[storage-prep] migrations_manifest.json is up to date (${migrations.length} migrations)`)
  process.exit(0)
}

writeFileSync(out, content)
console.log(`wrote ${migrations.length} migrations -> ${out}`)
