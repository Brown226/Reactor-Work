//! `reactor-storage-prep --cwd <dir>`
//!
//! Prints one JSON line describing whether the session database is already
//! migrated and can skip the full TypeScript `--prepare-storage` worker:
//!   {"status":"ready","path":"..."}
//!   {"status":"fallback","reason":"...","path":"..."}
//!
//! Always exits 0 for a verdict. The Host treats any non-zero exit, invalid
//! JSON or timeout as `fallback` and runs the existing TypeScript worker.

fn main() {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        // --cwd is accepted for interface parity with the worker invocation; the
        // default session database path does not depend on the working directory.
        if arg == "--cwd" {
            let _ = args.next();
        }
    }
    let (ready, path, reason) = reactor_storage_prep::run(&|key| std::env::var(key).ok());
    let output = if ready {
        serde_json::json!({
            "status": "ready",
            "path": path.map(|p| p.to_string_lossy().to_string()),
        })
    } else {
        serde_json::json!({
            "status": "fallback",
            "reason": reason,
            "path": path.map(|p| p.to_string_lossy().to_string()),
        })
    };
    println!("{output}");
}
