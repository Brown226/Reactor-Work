# reactor-kernel-shadow（路线 1 · 影子模式试点）

路线 1（Rust 内核进程 + Electron 薄壳）的第一步 1a「影子模式」原型：一个只读的 Rust 进程监管观察器，按 W1 基线相同的角色分类器持续观察 Electron 应用进程树（main / gpu / network / renderer / node-utility / agent-app-server / runtime-host），逐 tick 写 JSONL 并输出稳态摘要。

- **只读**：仅枚举进程、读取 cmdline/内存，不启动、不终止、不修改任何被观察进程，也不接入 Host/main 业务路径。
- **用途**：验证 Rust 内核进程能拿到与 TS 侧一致的进程/内存事实（与 W1 基线、`perf-baseline/measure.py` 口径对齐），为后续 1b（接管 PTY/更新器/引擎监管等低风险模块）提供影子对照基线。

## 构建与运行

```powershell
cargo build --release --manifest-path native/kernel-shadow/Cargo.toml
native/kernel-shadow/target/release/reactor-kernel-shadow.exe --pid <主进程pid> --seconds 15 --interval-ms 1000 --out shadow.jsonl
```

输出：stdout 一行 JSON 摘要；`--out` 指定的 JSONL 逐 tick 记录；同名前缀 `.summary.json` 包含 steady（最后 10 个 tick）各角色 count/WS/Private 的 mean/max。

## 边界（尚未做）

- 未包含进程监管动作（Job Object、子进程拉起/回收）、PTY、更新器、引擎生命周期；这些是 1b/1c 的接管范围，按模块加 flag 逐步切换。
- 未接入 Host 启动与 `zcode-protocol`；影子对照目前通过独立命令行运行。
