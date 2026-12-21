//! Route 1 shadow-mode pilot: read-only Rust process supervisor observer.
//!
//! usage: reactor-kernel-shadow --pid <main-pid> [--seconds 15] [--interval-ms 1000] [--out report.jsonl]
//!
//! Watches the Electron app process tree (main + descendants), classifies each
//! process into the same roles used by the W1 baseline, and emits one JSON
//! record per tick plus a final summary. It never touches the observed
//! processes or mutates any state; the goal is to prove that a Rust kernel
//! process can observe/classify/supervise the app tree with the same facts as
//! the TS Host before any module is actually taken over (route 1 step 1a).

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{create_dir_all, File, OpenOptions};
use std::io::{BufWriter, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use sysinfo::{Pid, System};

#[derive(Serialize, Clone)]
struct RoleAgg {
    count: usize,
    ws_mb: f64,
    private_mb: f64,
}

#[derive(Serialize)]
struct Tick {
    t_ms: u64,
    app_count: usize,
    app_ws_mb: f64,
    app_private_mb: f64,
    roles: HashMap<String, RoleAgg>,
}

#[derive(Serialize)]
struct RoleSummary {
    samples: usize,
    count_max: usize,
    ws_mean_mb: f64,
    ws_max_mb: f64,
    private_mean_mb: f64,
    private_max_mb: f64,
}

#[derive(Serialize)]
struct Summary {
    root_pid: u32,
    tick_count: usize,
    seconds: f64,
    ticks: Vec<Tick>,
    steady_roles: HashMap<String, RoleSummary>,
    steady_app_ws_mean_mb: f64,
    steady_app_private_mean_mb: f64,
    steady_app_count_max: usize,
}

fn classify(pid: u32, root: u32, name: &str, cmd: &str) -> String {
    let lower_name = name.to_lowercase();
    let lower_cmd = cmd.to_lowercase();
    if lower_name.contains("zcode-runtime-host") {
        return "runtime-host".to_string();
    }
    if lower_cmd.contains("app-server") && lower_cmd.contains(".cjs") {
        return "agent-app-server".to_string();
    }
    if pid == root {
        return "main".to_string();
    }
    if lower_cmd.contains("--type=renderer") {
        return "renderer".to_string();
    }
    if lower_cmd.contains("--type=gpu-process") {
        return "gpu".to_string();
    }
    if lower_cmd.contains("network.mojom.networkservice") {
        return "network".to_string();
    }
    if lower_cmd.contains("node.mojom.nodeservice") {
        return "node-utility".to_string();
    }
    if lower_cmd.contains("--type=utility") {
        return "utility".to_string();
    }
    if lower_name.ends_with(".exe") && lower_cmd.contains("reactor work") {
        return "other-electron".to_string();
    }
    format!("other:{name}")
}

struct SupervisorArgs {
    sidecar: String,
    cwd: String,
    timeout_ms: u64,
    health_out: Option<String>,
}

fn parse_supervisor_args(args: &[String]) -> Result<SupervisorArgs, String> {
    let mut sidecar: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut timeout_ms: u64 = 5_000;
    let mut health_out: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--sidecar" => {
                i += 1;
                sidecar = args.get(i).cloned();
            }
            "--cwd" => {
                i += 1;
                cwd = args.get(i).cloned();
            }
            "--timeout-ms" => {
                i += 1;
                if let Some(parsed) = args.get(i).and_then(|v| v.parse::<u64>().ok()) {
                    timeout_ms = parsed;
                }
            }
            "--health-out" => {
                i += 1;
                health_out = args.get(i).cloned();
            }
            other => return Err(format!("unknown supervisor argument: {other}")),
        }
        i += 1;
    }
    Ok(SupervisorArgs {
        sidecar: sidecar.ok_or_else(|| "missing --sidecar".to_string())?,
        cwd: cwd.ok_or_else(|| "missing --cwd".to_string())?,
        timeout_ms,
        health_out,
    })
}

#[cfg(windows)]
fn hide_console_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console_window(_command: &mut Command) {}

/// Route 1b pilot: supervise the low-risk storage-prep sidecar lifecycle.
/// This is the active (non-read-only) counterpart of the observer mode: it
/// spawns the sidecar, enforces a timeout, records a health event, and prints
/// the sidecar's last stdout line so the existing TS fast-path contract stays
/// unchanged. Any failure exits non-zero and the caller falls back to direct
/// spawning.
fn run_storage_prep_supervisor(args: &[String]) -> i32 {
    let parsed = match parse_supervisor_args(args) {
        Ok(value) => value,
        Err(reason) => {
            println!(
                "{}",
                serde_json::json!({ "status": "fallback", "reason": reason })
            );
            return 2;
        }
    };
    let started = Instant::now();
    let mut command = Command::new(&parsed.sidecar);
    command
        .arg("--cwd")
        .arg(&parsed.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_console_window(&mut command);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            println!(
                "{}",
                serde_json::json!({
                    "status": "fallback",
                    "reason": "spawn_failed",
                    "message": error.to_string()
                })
            );
            return 2;
        }
    };
    let child_pid = child.id();
    let mut stdout = match child.stdout.take() {
        Some(pipe) => pipe,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            println!(
                "{}",
                serde_json::json!({ "status": "fallback", "reason": "no_stdout" })
            );
            return 2;
        }
    };
    let reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stdout.read_to_end(&mut buffer);
        buffer
    });
    let deadline = started + Duration::from_millis(parsed.timeout_ms);
    let mut timed_out = false;
    let mut exit_code: Option<i32> = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
    }
    let output = reader.join().unwrap_or_default();
    let output_text = String::from_utf8_lossy(&output);
    let last_line = output_text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let ready = !timed_out
        && exit_code == Some(0)
        && serde_json::from_str::<serde_json::Value>(last_line)
            .ok()
            .and_then(|value| {
                value
                    .get("status")
                    .and_then(|status| status.as_str())
                    .map(|status| status == "ready")
            })
            .unwrap_or(false);
    let duration_ms = started.elapsed().as_millis() as u64;
    if let Some(path) = parsed.health_out.as_deref() {
        if let Some(parent) = Path::new(path).parent() {
            let _ = create_dir_all(parent);
        }
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(
                file,
                "{}",
                serde_json::json!({
                    "event": "supervised_exit",
                    "module": "storage-prep",
                    "childPid": child_pid,
                    "exitCode": exit_code,
                    "timedOut": timed_out,
                    "durationMs": duration_ms,
                    "outputBytes": output.len(),
                    "ready": ready
                })
            );
        }
    }
    if timed_out {
        println!(
            "{}",
            serde_json::json!({ "status": "fallback", "reason": "timeout" })
        );
        return 3;
    }
    if last_line.is_empty() {
        println!(
            "{}",
            serde_json::json!({ "status": "fallback", "reason": "empty_output" })
        );
        return 1;
    }
    println!("{last_line}");
    if ready {
        0
    } else {
        1
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("supervise-storage-prep") {
        std::process::exit(run_storage_prep_supervisor(&args[2..]));
    }
    let mut root_pid: Option<u32> = None;
    let mut seconds: f64 = 15.0;
    let mut interval_ms: u64 = 1000;
    let mut out_path: Option<String> = None;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--pid" => {
                i += 1;
                root_pid = args.get(i).and_then(|v| v.parse::<u32>().ok());
            }
            "--seconds" => {
                i += 1;
                seconds = args.get(i).and_then(|v| v.parse::<f64>().ok()).unwrap_or(seconds);
            }
            "--interval-ms" => {
                i += 1;
                interval_ms = args.get(i).and_then(|v| v.parse::<u64>().ok()).unwrap_or(interval_ms);
            }
            "--out" => {
                i += 1;
                out_path = args.get(i).cloned();
            }
            other => {
                eprintln!("unknown argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }
    let root = match root_pid {
        Some(pid) => pid,
        None => {
            eprintln!("usage: reactor-kernel-shadow --pid <main-pid> [--seconds 15] [--interval-ms 1000] [--out report.jsonl]");
            std::process::exit(2);
        }
    };
    let mut jsonl = out_path.as_ref().map(|p| BufWriter::new(File::create(p).expect("create out file")));
    let mut sys = System::new_all();
    let start = Instant::now();
    let mut ticks: Vec<Tick> = Vec::new();
    // Track process cmdlines once per pid (they do not change for the app tree).
    let mut cmd_cache: HashMap<u32, (String, String)> = HashMap::new();
    let tick_count_target = ((seconds * 1000.0) / interval_ms as f64).ceil() as usize;

    while ticks.len() < tick_count_target {
        sys.refresh_processes();
        let procs = sys.processes();
        // parent -> children map for this tick
        let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
        for (pid, proc_) in procs.iter() {
            if let Some(parent) = proc_.parent() {
                children.entry(parent.as_u32()).or_default().push(pid.as_u32());
            }
        }
        // BFS from root
        let mut tree: Vec<u32> = Vec::new();
        let mut stack: Vec<u32> = vec![root];
        let mut seen: HashSet<u32> = HashSet::new();
        while let Some(pid) = stack.pop() {
            if !seen.insert(pid) {
                continue;
            }
            if !procs.contains_key(&Pid::from_u32(pid)) {
                continue;
            }
            tree.push(pid);
            if let Some(kids) = children.get(&pid) {
                stack.extend(kids.iter().copied());
            }
        }
        let mut roles: HashMap<String, RoleAgg> = HashMap::new();
        let mut app_count = 0usize;
        let mut app_ws = 0f64;
        let mut app_private = 0f64;
        for pid in &tree {
            let proc_ = &procs[&Pid::from_u32(*pid)];
            let (name, cmd) = cmd_cache
                .entry(*pid)
                .or_insert_with(|| {
                    (
                        proc_.name().to_string(),
                        proc_.cmd().iter().cloned().collect::<Vec<_>>().join(" "),
                    )
                })
                .clone();
            let role = classify(*pid, root, &name, &cmd);
            if role.starts_with("other:") {
                continue;
            }
            let ws = proc_.memory() as f64 / 1048576.0;
            let private = proc_.virtual_memory() as f64 / 1048576.0;
            let agg = roles.entry(role).or_insert(RoleAgg { count: 0, ws_mb: 0.0, private_mb: 0.0 });
            agg.count += 1;
            agg.ws_mb += ws;
            agg.private_mb += private;
            app_count += 1;
            app_ws += ws;
            app_private += private;
        }
        let rounded_roles: HashMap<String, RoleAgg> = roles
            .into_iter()
            .map(|(k, v)| {
                (
                    k,
                    RoleAgg {
                        count: v.count,
                        ws_mb: (v.ws_mb * 10.0).round() / 10.0,
                        private_mb: (v.private_mb * 10.0).round() / 10.0,
                    },
                )
            })
            .collect();
        let tick = Tick {
            t_ms: start.elapsed().as_millis() as u64,
            app_count,
            app_ws_mb: (app_ws * 10.0).round() / 10.0,
            app_private_mb: (app_private * 10.0).round() / 10.0,
            roles: rounded_roles,
        };
        if let Some(writer) = jsonl.as_mut() {
            let _ = writeln!(writer, "{}", serde_json::to_string(&tick).unwrap());
            let _ = writer.flush();
        }
        ticks.push(tick);
        std::thread::sleep(Duration::from_millis(interval_ms));
    }

    // "steady" = last 10 ticks (or all if fewer)
    let steady_start = ticks.len().saturating_sub(10);
    let steady = &ticks[steady_start..];
    let mut role_series: HashMap<String, (usize, f64, f64, f64, f64)> = HashMap::new();
    for tick in steady {
        for (role, agg) in &tick.roles {
            let entry = role_series.entry(role.clone()).or_insert((0, 0.0, 0.0, 0.0, 0.0));
            entry.0 = entry.0.max(agg.count);
            entry.1 += agg.ws_mb;
            entry.2 = entry.2.max(agg.ws_mb);
            entry.3 += agg.private_mb;
            entry.4 = entry.4.max(agg.private_mb);
        }
    }
    let steady_roles: HashMap<String, RoleSummary> = role_series
        .into_iter()
        .map(|(role, (count_max, ws_sum, ws_max, priv_sum, priv_max))| {
            let samples = steady.len() as f64;
            (
                role,
                RoleSummary {
                    samples: steady.len(),
                    count_max,
                    ws_mean_mb: (ws_sum / samples * 10.0).round() / 10.0,
                    ws_max_mb: (ws_max * 10.0).round() / 10.0,
                    private_mean_mb: (priv_sum / samples * 10.0).round() / 10.0,
                    private_max_mb: (priv_max * 10.0).round() / 10.0,
                },
            )
        })
        .collect();
    let n = steady.len().max(1) as f64;
    let steady_app_ws_mean_mb = (steady.iter().map(|t| t.app_ws_mb).sum::<f64>() / n * 10.0).round() / 10.0;
    let steady_app_private_mean_mb = (steady.iter().map(|t| t.app_private_mb).sum::<f64>() / n * 10.0).round() / 10.0;
    let steady_app_count_max = steady.iter().map(|t| t.app_count).max().unwrap_or(0);
    let summary = Summary {
        root_pid: root,
        tick_count: ticks.len(),
        seconds: start.elapsed().as_secs_f64(),
        ticks,
        steady_roles,
        steady_app_ws_mean_mb,
        steady_app_private_mean_mb,
        steady_app_count_max,
    };
    let summary_path = out_path
        .as_ref()
        .map(|p| p.trim_end_matches(".jsonl").to_string() + ".summary.json")
        .unwrap_or_else(|| "kernel-shadow-summary.json".to_string());
    std::fs::write(&summary_path, serde_json::to_string_pretty(&summary).unwrap()).expect("write summary");
    println!(
        "{}",
        serde_json::to_string(&serde_json::json!({
            "rootPid": root,
            "ticks": summary.tick_count,
            "seconds": (summary.seconds * 10.0).round() / 10.0,
            "steadyAppCountMax": summary.steady_app_count_max,
            "steadyAppWsMeanMB": summary.steady_app_ws_mean_mb,
            "steadyAppPrivateMeanMB": summary.steady_app_private_mean_mb,
            "steadyRoles": summary.steady_roles,
            "summaryPath": summary_path,
        }))
        .unwrap()
    );
}

#[cfg(test)]
mod tests {
    use super::parse_supervisor_args;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn supervisor_args_parse_sidecar_cwd_timeout_and_health_log() {
        let parsed = parse_supervisor_args(&args(&[
            "--sidecar",
            "reactor-storage-prep.exe",
            "--cwd",
            "C:\\work",
            "--timeout-ms",
            "1234",
            "--health-out",
            "health.jsonl",
        ]))
        .expect("valid args");
        assert_eq!(parsed.sidecar, "reactor-storage-prep.exe");
        assert_eq!(parsed.cwd, "C:\\work");
        assert_eq!(parsed.timeout_ms, 1234);
        assert_eq!(parsed.health_out.as_deref(), Some("health.jsonl"));
    }

    #[test]
    fn supervisor_args_default_timeout_and_reject_missing_required() {
        assert!(parse_supervisor_args(&args(&["--sidecar", "x.exe"])).is_err());
        assert!(parse_supervisor_args(&args(&["--cwd", "c:\\work"])).is_err());
        let parsed = parse_supervisor_args(&args(&["--sidecar", "x.exe", "--cwd", "c:\\work"]))
            .expect("default timeout");
        assert_eq!(parsed.timeout_ms, 5000);
        assert!(parse_supervisor_args(&args(&["--unknown"])).is_err());
    }
}
