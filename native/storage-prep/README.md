# reactor-storage-prep

Route 0 (desktop performance) fast-path verifier for the session SQLite storage preparation step.

## Spec (short)

- **Problem**: On every desktop launch the Host runs the agent CLI worker `zcode.cjs app-server --stdio --prepare-storage` to open/migrate `~/.reactor/cli/db/db.sqlite`. Measured on 2026-12-19: the worker takes **~1.7 s** just to boot the bundle and emit its first frame; the SQLite check itself takes **~8 ms** when all 25 migrations are already applied.
- **Rule**: The Rust sidecar (`reactor-storage-prep.exe`) answers one question: "is the default session database already fully migrated with matching checksums, so the TypeScript worker would perform no writes?" If **yes**, the Host reports `checking` → `ready` and skips the worker. In **every** other case (missing DB, pending migration, checksum/alias mismatch, non-WAL journal, env/user-config override, error, timeout) it prints `status: "fallback"` and the Host runs the existing TypeScript worker unchanged.
- **Owner**: `packages/desktop/src/host/database-startup/storagePreparationProcesses.ts` stays the single owner of the preparation flow; the sidecar is a read-only (`PRAGMA query_only = ON`) verifier with no state of its own.
- **Contract**: stdout single-line JSON `{"status":"ready","path":...}` or `{"status":"fallback","reason":...,"path":...}`; exit 0. The Host computes `databaseId = sha256(path)` and performs the same `observePath` / reuse handshake as the worker path.
- **Acceptance**:
  - `cargo test` covers ready / missing DB / pending migration / checksum mismatch / non-WAL / env override / user-config override.
  - On a copy of the real `1.5.0` session DB the sidecar returns `ready` and is ≥ 20× faster than booting the TypeScript worker.
  - `ZCODE_STORAGE_PREP_FASTPATH=0` or a missing binary keeps the legacy path.

## Build & generate manifest

Run from the repository root:

```powershell
pnpm build:storage-prep
# = 清单 --check -> cargo build --release -> 复制到 packages/desktop/bundled-tools/win32-x64/storage-prep/
```

单独运行：

```powershell
pnpm exec tsx native/storage-prep/scripts/gen-migrations-manifest.ts   # 生成清单
pnpm exec tsx native/storage-prep/scripts/gen-migrations-manifest.ts --check
cargo build --release --manifest-path native/storage-prep/Cargo.toml
```

Binary: `native/storage-prep/target/release/reactor-storage-prep.exe`；打包时由 `electron-builder.config.js` 的 `extraResources` 放到 `resources/tools/storage-prep/reactor-storage-prep.exe`（仅 win32）。

> 完整打包（`node packages/desktop/scripts/bundle.mjs win x64 ...` 且未跳过 prepare/build）还需要 PATH 中可用：Rust stable MSVC 工具链（`cargo`）、Visual Studio Build Tools（含 `cmake`，`prepare:windows-runtime-host` 使用）。本次验证环境：`cargo 1.100.0` + VS 2022 BuildTools 自带 `cmake 3.31.6-msvc6`。

The Host resolves the sidecar in this order:

1. `ZCODE_STORAGE_PREP_SIDECAR` (explicit path)
2. `<resources>/tools/storage-prep/reactor-storage-prep.exe` (packaged layout, added later)
3. `native/storage-prep/target/release/reactor-storage-prep.exe` walking up from the Host module (development tree)

The manifest is generated from `SQLITE_MIGRATIONS` (`apps/zcode-cli/packages/adapters/src/storage/session-store/migrations.ts`); regenerate it whenever a session migration is added or changed:

```powershell
pnpm exec tsx native/storage-prep/scripts/gen-migrations-manifest.ts
pnpm exec tsx native/storage-prep/scripts/gen-migrations-manifest.ts --check
```

**Invariant**: the manifest is embedded into the binary at compile time and is the only list the sidecar trusts. A stale manifest (a new TypeScript migration not yet regenerated) would make the sidecar skip that migration, so `--check` must pass before building or packaging the sidecar (wire it into the build/CI step that ships `reactor-storage-prep.exe`).
