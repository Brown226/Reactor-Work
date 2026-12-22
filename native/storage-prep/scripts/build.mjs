// Builds reactor-storage-prep.exe and stages it into desktop bundled-tools so
// electron-builder can ship it at resources/tools/storage-prep/.
//
// Run from anywhere: node native/storage-prep/scripts/build.mjs
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const crateDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const repoRoot = resolve(crateDir, "..", "..")
const tsxCli = join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs")
const generator = join(crateDir, "scripts", "gen-migrations-manifest.ts")

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options })
  if (result.error) {
    console.error(`[storage-prep] failed to start ${command}: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// 1) A stale manifest would let the sidecar skip a newly added TypeScript migration.
run(process.execPath, [tsxCli, generator, "--check"], { cwd: repoRoot })

// 2) Build the release binary (Windows x64 MSVC toolchain).
const cargoHome = process.env.CARGO_HOME ?? join(process.env.USERPROFILE ?? "", ".cargo")
const cargo = process.env.CARGO ?? (existsSync(join(cargoHome, "bin", "cargo.exe")) ? join(cargoHome, "bin", "cargo.exe") : "cargo")
run(cargo, ["build", "--release", "--manifest-path", join(crateDir, "Cargo.toml")], { cwd: repoRoot })

// 3) Stage into bundled-tools/<platform>/storage-prep for electron-builder extraResources.
const metadata = spawnSync(
  cargo,
  ["metadata", "--format-version", "1", "--no-deps", "--manifest-path", join(crateDir, "Cargo.toml")],
  { cwd: repoRoot, encoding: "utf8" },
)
let cargoTargetDir = join(crateDir, "target")
if (metadata.status === 0) {
  try {
    const targetDir = JSON.parse(metadata.stdout).target_directory
    if (typeof targetDir === "string" && targetDir.trim()) cargoTargetDir = targetDir
  } catch {}
}
const platformKey = process.env.ZCODE_STORAGE_PREP_TARGET_PLATFORM ?? "win32-x64"
const stagedDir = join(repoRoot, "packages", "desktop", "bundled-tools", platformKey, "storage-prep")
mkdirSync(stagedDir, { recursive: true })
const target = join(stagedDir, "reactor-storage-prep.exe")
copyFileSync(join(cargoTargetDir, "release", "reactor-storage-prep.exe"), target)
console.log(`[storage-prep] staged -> ${target}`)
