// Generates src/migrations_manifest.json from the TypeScript session-store migrations.
// Run from the repository root:
//   pnpm exec tsx native/storage-prep/scripts/gen-migrations-manifest.ts
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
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
writeFileSync(
  out,
  `${JSON.stringify(
    {
      version: 1,
      defaultDbRelativePath: `${USER_DATA_DIR_NAME}/cli/db/db.sqlite`,
      migrations,
    },
    null,
    2,
  )}\n`,
)
console.log(`wrote ${migrations.length} migrations -> ${out}`)
