# 桌面端开发启动（热更新）：tsup watch + Vite HMR + Electron 自动重启。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File Server-V2\scripts\dev-desktop.ps1
#
# 桌面端连的服务端地址填 http://127.0.0.1:5173（scripts/dev.ps1 起的那个），
# 它的 issuer 也是 5173，客户端不会再报地址不一致。
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $root
$desktop = Join-Path $repo 'packages\desktop'

# 1) node 与 pnpm 的 shim 里烘死了别的用户名路径，必须显式告诉它真路径。
$nodeDir = 'C:\Users\tiankd\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin'
$pnpmCjs = 'C:\Users\tiankd\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.cjs'
if (-not (Test-Path "$nodeDir\node.exe")) { throw "找不到 node: $nodeDir" }
if (-not (Test-Path $pnpmCjs)) { throw "找不到 pnpm.cjs: $pnpmCjs" }
$env:DSH_NODE = "$nodeDir\node.exe"
$env:DSH_PNPM_BIN = $pnpmCjs
$env:PATH = "$nodeDir;C:\Users\tiankd\AppData\Local\deepseek-harness\bin;$env:PATH"

# 2) 服务端地址（issuer 必须与之一致，否则客户端会拒绝）。
$env:MONKEYAI_DEV_BACKEND_URL = 'http://127.0.0.1:5173'
$env:MONKEYAI_DEV_API_URL = 'http://127.0.0.1:5173'
$env:MONKEYAI_DEV_GATEWAY_URL = 'http://127.0.0.1:5173'

Write-Host '桌面端热更新：tsup watch + Vite HMR + Electron' -ForegroundColor Cyan
Write-Host '服务端地址填：http://127.0.0.1:5173' -ForegroundColor Green

Set-Location $repo
& cmd /c "pnpm --filter @zcode/desktop dev"
